'use server'

import { prisma } from '@/lib/prisma'
import { requireSessionRole, getSessionUser } from '@/lib/auth/session'
import { computeStudentBerkasInfo, EMPTY_BERKAS_INFO } from '@/lib/student-documents-status'

async function attachBerkasInfoToStudents<T extends { nama?: string | null; nik?: string | null }>(
  students: T[]
): Promise<Array<T & { berkas_info: ReturnType<typeof computeStudentBerkasInfo> }>> {
  if (students.length === 0) return []

  const ppdbRecords = await prisma.ppdb.findMany({
    select: {
      id: true,
      student_name: true,
      child_details: true,
      ppdb_documents_tk: { select: { type: true, file_url: true } },
      payments_tk: { select: { proof: true } },
    },
  })

  const ppdbMap = new Map<string, ReturnType<typeof computeStudentBerkasInfo>>()
  for (const p of ppdbRecords) {
    const info = computeStudentBerkasInfo(p.ppdb_documents_tk, p.payments_tk)
    const nameKey = (p.student_name || '').trim().toLowerCase()
    if (nameKey) {
      const prev = ppdbMap.get(nameKey)
      if (!prev || info.total_files > prev.total_files) ppdbMap.set(nameKey, info)
    }
    const cd = p.child_details as Record<string, any> | null
    if (cd?.nik) {
      const nikKey = String(cd.nik).trim()
      const prev = ppdbMap.get(nikKey)
      if (!prev || info.total_files > prev.total_files) ppdbMap.set(nikKey, info)
    }
  }

  return students.map((s) => {
    const byNik = s.nik ? ppdbMap.get(String(s.nik).trim()) : undefined
    const byName = s.nama ? ppdbMap.get(s.nama.trim().toLowerCase()) : undefined
    return {
      ...s,
      berkas_info: byNik || byName || EMPTY_BERKAS_INFO,
    }
  })
}

export interface StudentFullDetailResponse {
  success: boolean
  error?: string
  student?: any
  parent?: any
  ppdb?: any
  documents?: any[]
  payment?: any
  user?: any
}

export async function getStudentFullDetail(studentId: string): Promise<StudentFullDetailResponse> {
  try {
    await requireSessionRole(['super_admin', 'admin', 'guru'])

    if (!studentId) {
      return { success: false, error: 'ID Murid tidak valid.' }
    }

    const student = await prisma.student.findUnique({
      where: { id: studentId },
      include: {
        classes_tk: true,
        parents_tk: true,
      },
    })

    if (!student) {
      return { success: false, error: 'Data murid tidak ditemukan.' }
    }

    const parent = student.parents_tk?.[0] || null

    // Find linked portal user account
    let user: any = null
    if (student.user_id) {
      user = await prisma.user.findUnique({
        where: { id: student.user_id },
        select: {
          id: true,
          username: true,
          email: true,
          role: true,
          initial_password: true,
          status: true,
        },
      })
    }

    // Find linked PPDB record
    let ppdb: any = null
    if (student.nik) {
      ppdb = await prisma.ppdb.findFirst({
        where: {
          child_details: {
            path: ['nik'],
            equals: student.nik,
          },
        },
      })
    }

    if (!ppdb && student.nama) {
      ppdb = await prisma.ppdb.findFirst({
        where: {
          student_name: {
            equals: student.nama,
            mode: 'insensitive',
          },
        },
      })
    }

    let documents: any[] = []
    let payment: any = null

    if (ppdb) {
      const [docsData, paymentData] = await Promise.all([
        prisma.ppdbDocument.findMany({
          where: { ppdb_id: ppdb.id },
          orderBy: { id: 'asc' },
        }),
        prisma.payment.findFirst({
          where: { ppdb_id: ppdb.id },
          orderBy: { created_at: 'desc' },
        }),
      ])

      documents = docsData || []
      payment = paymentData || null
    }

    return {
      success: true,
      student,
      parent,
      ppdb,
      documents,
      payment,
      user,
    }
  } catch (err: any) {
    console.error('Error fetching student full detail:', err)
    return {
      success: false,
      error: err.message || 'Gagal memuat detail data murid.',
    }
  }
}

export interface TeacherPlottedDataResponse {
  success: boolean
  error?: string
  isTeacher: boolean
  teacher?: any
  classes: any[]
  students: any[]
}

export async function getTeacherPlottedClassAndStudents(): Promise<TeacherPlottedDataResponse> {
  try {
    const user = await getSessionUser()
    if (!user) {
      return { success: false, error: 'Sesi login tidak ditemukan.', isTeacher: false, classes: [], students: [] }
    }

    // Jika Super Admin atau Admin, berikan semua kelas dan semua murid aktif
    if (['super_admin', 'admin'].includes(user.role)) {
      const [allClasses, allStudents] = await Promise.all([
        prisma.class.findMany({
          include: { teachers_tk: true, teachers2_tk: true },
          orderBy: { nama: 'asc' },
        }),
        prisma.student.findMany({
          where: { status: 'active' },
          include: { classes_tk: true, parents_tk: true },
          orderBy: { nama: 'asc' },
        }),
      ])
      const enrichedStudents = await attachBerkasInfoToStudents(allStudents)
      return {
        success: true,
        isTeacher: false,
        classes: JSON.parse(JSON.stringify(allClasses)),
        students: JSON.parse(JSON.stringify(enrichedStudents)),
      }
    }

    // Jika Guru, cari akun teacher berdasarkan user_id
    let teacher = await prisma.teacher.findFirst({
      where: { user_id: user.id },
      include: {
        classes_tk: true,
        classes2_tk: true,
      },
    })

    // Fallback jika belum terhubung via user_id
    if (!teacher && user.email) {
      teacher = await prisma.teacher.findFirst({
        where: {
          OR: [
            { nama: { contains: user.username, mode: 'insensitive' } },
            { hp: { not: null } },
          ],
        },
        include: {
          classes_tk: true,
          classes2_tk: true,
        },
      })
    }

    if (!teacher) {
      return {
        success: true,
        isTeacher: true,
        classes: [],
        students: [],
      }
    }

    const classes = [...(teacher.classes_tk || []), ...(teacher.classes2_tk || [])]
    if (classes.length === 0) {
      return {
        success: true,
        isTeacher: true,
        teacher: JSON.parse(JSON.stringify(teacher)),
        classes: [],
        students: [],
      }
    }

    const classIds = classes.map((c) => c.id)

    // Ambil murid yang SUDAH di-plotting ke kelas guru ini
    const students = await prisma.student.findMany({
      where: {
        kelas_id: { in: classIds },
        status: 'active',
      },
      include: {
        classes_tk: {
          include: {
            teachers_tk: true,
            teachers2_tk: true,
          },
        },
        parents_tk: true,
      },
      orderBy: { nama: 'asc' },
    })

    const enrichedStudents = await attachBerkasInfoToStudents(students)

    return {
      success: true,
      isTeacher: true,
      teacher: JSON.parse(JSON.stringify(teacher)),
      classes: JSON.parse(JSON.stringify(classes)),
      students: JSON.parse(JSON.stringify(enrichedStudents)),
    }
  } catch (err: any) {
    console.error('getTeacherPlottedClassAndStudents error:', err)
    return {
      success: false,
      error: err.message || 'Gagal memuat data kelas guru.',
      isTeacher: false,
      classes: [],
      students: [],
    }
  }
}
