import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getRequestUser } from '@/lib/auth/request'
import { readStoredFile, storagePathFromUrl } from '@/lib/storage'
import { buildZipBuffer, sanitizeZipSegment, type ZipEntryInput } from '@/lib/zip'

export const dynamic = 'force-dynamic'

const DOCUMENT_LABELS: Record<string, string> = {
  kk: 'Kartu Keluarga',
  akta: 'Akta Kelahiran',
  foto_anak: 'Foto Anak',
  ktp_ortu: 'KTP Orang Tua',
  ktp_ayah: 'KTP Ayah',
  ktp_ibu: 'KTP Ibu',
  surat_mutasi: 'Surat Mutasi',
  surat_lulus_kb: 'Surat Keterangan Lulus KB',
  bukti_pembayaran: 'Bukti Pembayaran',
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}

function getDocumentLabel(type: string): string {
  const normalized = (type || '').trim().toLowerCase()
  return DOCUMENT_LABELS[normalized] || sanitizeZipSegment(type, 'Berkas')
}

function extractExtensionFromUrl(url: string): string {
  const cleanUrl = (url || '').split('?')[0].split('#')[0]
  const lastSegment = cleanUrl.split('/').pop() || ''
  const dotIdx = lastSegment.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < lastSegment.length - 1) {
    const ext = lastSegment.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
    if (ext && ext.length <= 6) return ext
  }
  return ''
}

async function fetchDocumentBuffer(fileUrl: string): Promise<{ buffer: Buffer; ext: string } | null> {
  if (!fileUrl) return null

  let ext = extractExtensionFromUrl(fileUrl)

  // 1. Try reading directly from local storage
  const parsedStorage = storagePathFromUrl(fileUrl)
  if (parsedStorage) {
    try {
      const buffer = await readStoredFile(parsedStorage.bucket, parsedStorage.objectPath)
      if (!ext) {
        ext = extractExtensionFromUrl(parsedStorage.objectPath)
      }
      return { buffer, ext: ext || 'bin' }
    } catch {
      // Fallback to remote HTTP fetch if fileUrl is an absolute URL
    }
  }

  // 2. Fallback: fetch remote URL if applicable
  if (/^https?:\/\//i.test(fileUrl)) {
    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 10000)
      const res = await fetch(fileUrl, { signal: controller.signal })
      clearTimeout(timeout)
      if (!res.ok) return null
      const arrayBuf = await res.arrayBuffer()
      if (!ext) {
        const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
        ext = MIME_TO_EXT[contentType] || 'bin'
      }
      return { buffer: Buffer.from(arrayBuf), ext }
    } catch {
      return null
    }
  }

  return null
}

function normalizeKey(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

export async function GET(request: NextRequest) {
  try {
    const user = await getRequestUser(request)
    if (!user || !['super_admin', 'admin', 'guru'].includes(user.role)) {
      return NextResponse.json(
        { error: 'Anda tidak memiliki izin untuk mengunduh berkas siswa.' },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const classIdParam = (searchParams.get('classId') || 'all').trim()
    const statusParam = (searchParams.get('status') || (user.role === 'guru' ? 'active' : 'all')).trim()
    const scopeParam = (searchParams.get('scope') || 'students').trim() // 'students' | 'all'
    const includePayments = searchParams.get('includePayments') !== 'false'

    // If guru, restrict strictly to classes assigned to this teacher
    let allowedClassIds: string[] | null = null
    if (user.role === 'guru') {
      let teacher = await prisma.teacher.findFirst({
        where: { user_id: user.id },
        include: { classes_tk: true, classes2_tk: true },
      })
      if (!teacher && user.username) {
        teacher = await prisma.teacher.findFirst({
          where: { nama: { contains: user.username, mode: 'insensitive' } },
          include: { classes_tk: true, classes2_tk: true },
        })
      }
      const teacherClasses = [...(teacher?.classes_tk || []), ...(teacher?.classes2_tk || [])]
      allowedClassIds = teacherClasses.map((c) => c.id)
      if (allowedClassIds.length === 0) {
        return NextResponse.json(
          { error: 'Anda belum ditugaskan sebagai wali kelas pada kelas manapun.' },
          { status: 404 }
        )
      }
    }

    // Build student filter
    const studentWhere: any = {}
    if (statusParam !== 'all') {
      studentWhere.status = statusParam
    }
    if (allowedClassIds) {
      if (classIdParam !== 'all' && classIdParam !== 'unassigned') {
        if (!allowedClassIds.includes(classIdParam)) {
          return NextResponse.json({ error: 'Anda tidak memiliki akses ke kelas tersebut.' }, { status: 403 })
        }
        studentWhere.kelas_id = classIdParam
      } else {
        studentWhere.kelas_id = { in: allowedClassIds }
      }
    } else if (classIdParam === 'unassigned') {
      studentWhere.kelas_id = null
    } else if (classIdParam !== 'all') {
      studentWhere.kelas_id = classIdParam
    }

    // Fetch students & all PPDB records with their documents and payments in parallel
    const [students, ppdbRecords] = await Promise.all([
      prisma.student.findMany({
        where: studentWhere,
        include: {
          classes_tk: true,
        },
        orderBy: [{ classes_tk: { nama: 'asc' } }, { nama: 'asc' }],
      }),
      prisma.ppdb.findMany({
        include: {
          ppdb_documents_tk: {
            orderBy: { id: 'asc' },
          },
          payments_tk: {
            orderBy: { created_at: 'desc' },
          },
        },
        orderBy: { created_at: 'desc' },
      }),
    ])

    // Index PPDB records by NIK and normalized student_name for O(1) lookup,
    // preferring the record that has more files (documents + payment proofs)
    const countPpdbFiles = (p: (typeof ppdbRecords)[number]) =>
      (p.ppdb_documents_tk?.filter((d) => Boolean(d.file_url)).length || 0) +
      (p.payments_tk?.filter((pay) => Boolean(pay.proof)).length || 0)

    const ppdbByNik = new Map<string, (typeof ppdbRecords)[number]>()
    const ppdbByName = new Map<string, (typeof ppdbRecords)[number]>()
    for (const p of ppdbRecords) {
      const cd = p.child_details as Record<string, any> | null
      const nik = normalizeKey(cd?.nik ? String(cd.nik) : '')
      if (nik) {
        const prev = ppdbByNik.get(nik)
        if (!prev || countPpdbFiles(p) > countPpdbFiles(prev)) {
          ppdbByNik.set(nik, p)
        }
      }
      const nameKey = normalizeKey(p.student_name)
      if (nameKey) {
        const prev = ppdbByName.get(nameKey)
        if (!prev || countPpdbFiles(p) > countPpdbFiles(prev)) {
          ppdbByName.set(nameKey, p)
        }
      }
    }

    type TargetStudent = {
      name: string
      className: string
      identifier: string
      ppdb: (typeof ppdbRecords)[number] | null
    }

    const matchedPpdbIds = new Set<string>()
    const targets: TargetStudent[] = []

    for (const student of students) {
      const nikKey = normalizeKey(student.nik)
      const nameKey = normalizeKey(student.nama)
      const matchedPpdb = (nikKey ? ppdbByNik.get(nikKey) : undefined) || ppdbByName.get(nameKey) || null
      if (matchedPpdb) {
        matchedPpdbIds.add(matchedPpdb.id)
      }
      const className = student.classes_tk?.nama
        ? student.classes_tk.nama
        : 'Belum Ada Kelas'

      targets.push({
        name: student.nama || 'Tanpa Nama',
        className,
        identifier: student.nisn || student.nik || student.id.slice(0, 6),
        ppdb: matchedPpdb,
      })
    }

    // If scope=all (e.g., triggered from Admin PPDB page) and user is admin/super_admin with no specific class filter,
    // also include PPDB applicants that are not yet in students_tk
    if (scopeParam === 'all' && !allowedClassIds && (classIdParam === 'all' || classIdParam === 'unassigned')) {
      for (const p of ppdbRecords) {
        if (matchedPpdbIds.has(p.id)) continue
        const hasAnyFile =
          (p.ppdb_documents_tk && p.ppdb_documents_tk.length > 0) ||
          (includePayments && p.payments_tk?.some((pay) => Boolean(pay.proof)))
        if (!hasAnyFile) continue

        const cd = p.child_details as Record<string, any> | null
        const program = cd?.program || cd?.kelompok || ''
        const fallbackClass = program ? `Belum Ada Kelas - ${program}` : 'Belum Ada Kelas'

        targets.push({
          name: p.student_name || 'Tanpa Nama',
          className: fallbackClass,
          identifier: cd?.nik ? String(cd.nik) : p.id.slice(0, 6),
          ppdb: p,
        })
      }
    }

    if (targets.length === 0) {
      return NextResponse.json(
        { error: 'Tidak ada data siswa yang sesuai dengan filter.' },
        { status: 404 }
      )
    }

    // Track used folder paths so students with identical names in the same class don't collide
    const usedStudentFolders = new Set<string>()
    const zipEntries: ZipEntryInput[] = []

    let studentsWithFiles = 0
    let totalFilesAdded = 0
    const studentsWithoutFiles: string[] = []
    const failedFiles: string[] = []
    const classStats = new Map<string, { students: number; files: number }>()

    for (const target of targets) {
      const classFolder = sanitizeZipSegment(target.className, 'Belum Ada Kelas')
      let studentFolderBase = sanitizeZipSegment(target.name, 'Tanpa Nama')
      let folderKey = `${classFolder.toLowerCase()}/${studentFolderBase.toLowerCase()}`

      if (usedStudentFolders.has(folderKey)) {
        const suffix = sanitizeZipSegment(target.identifier, '2')
        studentFolderBase = `${studentFolderBase} (${suffix})`
        folderKey = `${classFolder.toLowerCase()}/${studentFolderBase.toLowerCase()}`
        let counter = 2
        while (usedStudentFolders.has(folderKey)) {
          studentFolderBase = `${sanitizeZipSegment(target.name, 'Tanpa Nama')} (${counter})`
          folderKey = `${classFolder.toLowerCase()}/${studentFolderBase.toLowerCase()}`
          counter++
        }
      }
      usedStudentFolders.add(folderKey)

      const stat = classStats.get(classFolder) || { students: 0, files: 0 }
      stat.students += 1

      // Collect candidate files for this student
      const candidateFiles: Array<{ label: string; url: string }> = []
      const seenUrls = new Set<string>()

      if (target.ppdb?.ppdb_documents_tk) {
        for (const doc of target.ppdb.ppdb_documents_tk) {
          if (!doc.file_url || seenUrls.has(doc.file_url)) continue
          seenUrls.add(doc.file_url)
          candidateFiles.push({
            label: getDocumentLabel(doc.type),
            url: doc.file_url,
          })
        }
      }

      if (includePayments && target.ppdb?.payments_tk) {
        for (const pay of target.ppdb.payments_tk) {
          if (!pay.proof || seenUrls.has(pay.proof)) continue
          seenUrls.add(pay.proof)
          candidateFiles.push({
            label: 'Bukti Transfer',
            url: pay.proof,
          })
        }
      }

      if (candidateFiles.length === 0) {
        studentsWithoutFiles.push(`${classFolder} / ${studentFolderBase}`)
        classStats.set(classFolder, stat)
        continue
      }

      const usedFileNames = new Set<string>()
      let studentFileCount = 0

      for (const fileItem of candidateFiles) {
        const fetched = await fetchDocumentBuffer(fileItem.url)
        if (!fetched) {
          failedFiles.push(`${classFolder}/${studentFolderBase} - ${fileItem.label} (${fileItem.url})`)
          continue
        }

        const safeBase = sanitizeZipSegment(fileItem.label, 'Berkas')
        let fileName = `${safeBase}.${fetched.ext}`
        let counter = 2
        while (usedFileNames.has(fileName.toLowerCase())) {
          fileName = `${safeBase}_${counter}.${fetched.ext}`
          counter++
        }
        usedFileNames.add(fileName.toLowerCase())

        zipEntries.push({
          path: `${classFolder}/${studentFolderBase}/${fileName}`,
          data: fetched.buffer,
        })

        studentFileCount += 1
        totalFilesAdded += 1
        stat.files += 1
      }

      if (studentFileCount > 0) {
        studentsWithFiles += 1
      } else {
        studentsWithoutFiles.push(`${classFolder} / ${studentFolderBase}`)
      }

      classStats.set(classFolder, stat)
    }

    if (totalFilesAdded === 0) {
      return NextResponse.json(
        {
          error:
            'Belum ada berkas siswa yang tersimpan di server untuk data yang dipilih. Pastikan siswa sudah mengunggah dokumen pendaftaran.',
        },
        { status: 404 }
      )
    }

    // Add a clean Indonesian summary file at the root of the ZIP
    const nowFormatted = new Date().toLocaleString('id-ID', {
      dateStyle: 'full',
      timeStyle: 'medium',
      timeZone: 'Asia/Jakarta',
    })
    const summaryLines: string[] = [
      '====================================================================',
      'RINGKASAN UNDUHAN BERKAS SISWA/SISWI - KB & TK ISTIQAMAH BANDUNG',
      '====================================================================',
      `Tanggal Unduh       : ${nowFormatted} WIB`,
      `Struktur Folder     : <Nama Kelas>/<Nama Siswa>/<Nama Berkas>`,
      `Total Siswa Diproses: ${targets.length}`,
      `Siswa Dengan Berkas : ${studentsWithFiles}`,
      `Total File Diunduh  : ${totalFilesAdded}`,
      '',
      '--- Ringkasan Per Kelas ---',
    ]

    for (const [cls, info] of Array.from(classStats.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      summaryLines.push(`- ${cls}: ${info.students} siswa, ${info.files} berkas`)
    }

    if (studentsWithoutFiles.length > 0) {
      summaryLines.push('', `--- Siswa Tanpa Berkas (${studentsWithoutFiles.length}) ---`)
      for (const s of studentsWithoutFiles) {
        summaryLines.push(`- ${s}`)
      }
    }

    if (failedFiles.length > 0) {
      summaryLines.push('', `--- Berkas Tidak Ditemukan di Storage (${failedFiles.length}) ---`)
      for (const f of failedFiles) {
        summaryLines.push(`- ${f}`)
      }
    }

    zipEntries.unshift({
      path: 'RINGKASAN_BERKAS.txt',
      data: Buffer.from(summaryLines.join('\r\n'), 'utf8'),
    })

    const zipBuffer = buildZipBuffer(zipEntries)
    const dateStamp = new Date().toISOString().slice(0, 10)
    let fileSuffix = 'semua_kelas'
    if (classIdParam === 'unassigned') {
      fileSuffix = 'belum_ada_kelas'
    } else if (classIdParam !== 'all' && students[0]?.classes_tk?.nama) {
      fileSuffix = sanitizeZipSegment(students[0].classes_tk.nama, 'kelas')
        .toLowerCase()
        .replace(/\s+/g, '_')
    }

    const downloadFilename = `berkas_siswa_${fileSuffix}_${dateStamp}.zip`

    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${downloadFilename}"`,
        'Content-Length': String(zipBuffer.length),
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Total-Files': String(totalFilesAdded),
        'X-Total-Students': String(studentsWithFiles),
      },
    })
  } catch (error: any) {
    console.error('Error downloading student documents ZIP:', error)
    return NextResponse.json(
      { error: error?.message || 'Terjadi kesalahan saat menyiapkan arsip berkas siswa.' },
      { status: 500 }
    )
  }
}
