'use client'

import * as XLSX from 'xlsx'
import { toast } from 'sonner'
import {
  EMPTY_BERKAS_INFO,
  formatDocumentTypeLabel,
  type StudentBerkasInfo,
} from '@/lib/student-documents-status'

export interface ExportableStudentRow {
  nama?: string | null
  nisn?: string | null
  nik?: string | null
  jenis_kelamin?: string | null
  tempat_lahir?: string | null
  tanggal_lahir?: string | null
  agama?: string | null
  alamat?: string | null
  status?: string | null
  source?: string | null
  classes_tk?: { nama?: string | null } | null
  parents_tk?: Array<{
    nama_ayah?: string | null
    nama_ibu?: string | null
    hp?: string | null
  }> | null
  berkas_info?: StudentBerkasInfo | null
}

function formatDateID(val?: string | null): string {
  if (!val) return '-'
  const d = new Date(val)
  if (Number.isNaN(d.getTime())) return String(val)
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

function formatSourceLabel(source?: string | null): string {
  if (source === 'import') return 'Hasil Import'
  if (source === 'ppdb') return 'PPDB Online'
  if (source === 'manual') return 'Input Langsung'
  return '-'
}

export function exportStudentsWithBerkasToExcel(
  students: ExportableStudentRow[],
  filenamePrefix = 'Data_Siswa_dan_Status_Berkas'
) {
  if (!students || students.length === 0) {
    toast.error('Tidak ada data siswa yang dapat diekspor ke Excel.')
    return false
  }

  try {
    const rows = students.map((s, idx) => {
      const berkas = s.berkas_info || EMPTY_BERKAS_INFO
      const parent = s.parents_tk?.[0]
      const className = s.classes_tk?.nama || 'Belum Ada Kelas'

      const docNames = [
        ...berkas.document_types.map(formatDocumentTypeLabel),
        ...(berkas.payment_proof_count > 0 && !berkas.document_types.includes('bukti_pembayaran')
          ? ['Bukti Pembayaran']
          : []),
      ]

      return {
        No: idx + 1,
        'Nama Siswa': s.nama || '-',
        Kelas: className,
        NISN: s.nisn || '-',
        NIK: s.nik || '-',
        'L/P': s.jenis_kelamin === 'P' ? 'Perempuan' : s.jenis_kelamin === 'L' ? 'Laki-laki' : '-',
        'Tempat Lahir': s.tempat_lahir || '-',
        'Tanggal Lahir': formatDateID(s.tanggal_lahir),
        'Nama Ayah': parent?.nama_ayah || '-',
        'Nama Ibu': parent?.nama_ibu || '-',
        'HP / WA Orang Tua': parent?.hp || '-',
        Alamat: s.alamat || '-',
        'Sumber Data': formatSourceLabel(s.source),
        'Status Siswa': s.status === 'active' ? 'Aktif' : 'Nonaktif / Alumni',
        'Status Berkas': berkas.label,
        'Total File': berkas.total_files,
        'Kartu Keluarga': berkas.has_kk ? 'Ada' : 'Belum',
        'Akta Kelahiran': berkas.has_akta ? 'Ada' : 'Belum',
        'KTP Orang Tua': berkas.has_ktp_ortu ? 'Ada' : 'Belum',
        'Foto Anak': berkas.has_foto_anak ? 'Ada' : 'Belum',
        'Bukti Pembayaran': berkas.has_payment_proof ? 'Ada' : 'Belum',
        'Daftar Berkas Tersimpan': docNames.length > 0 ? docNames.join(', ') : '-',
      }
    })

    // Build per-class summary sheet
    const classMap = new Map<
      string,
      { total: number; lengkap: number; sebagian: number; belum: number; totalFiles: number }
    >()
    for (const s of students) {
      const className = s.classes_tk?.nama || 'Belum Ada Kelas'
      const berkas = s.berkas_info || EMPTY_BERKAS_INFO
      const stat = classMap.get(className) || {
        total: 0,
        lengkap: 0,
        sebagian: 0,
        belum: 0,
        totalFiles: 0,
      }
      stat.total += 1
      if (berkas.status === 'lengkap') stat.lengkap += 1
      else if (berkas.status === 'sebagian') stat.sebagian += 1
      else stat.belum += 1
      stat.totalFiles += berkas.total_files
      classMap.set(className, stat)
    }

    const summaryRows = Array.from(classMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([kelas, st], idx) => {
        const adaBerkas = st.lengkap + st.sebagian
        const pct = st.total > 0 ? Math.round((adaBerkas / st.total) * 100) : 0
        return {
          No: idx + 1,
          Kelas: kelas,
          'Total Siswa': st.total,
          'Berkas Lengkap': st.lengkap,
          'Berkas Sebagian': st.sebagian,
          'Belum Ada Berkas': st.belum,
          'Total File': st.totalFiles,
          'Persentase Ada Berkas (%)': `${pct}%`,
        }
      })

    const wb = XLSX.utils.book_new()
    const wsStudents = XLSX.utils.json_to_sheet(rows)
    wsStudents['!cols'] = [
      { wch: 5 },  // No
      { wch: 28 }, // Nama Siswa
      { wch: 24 }, // Kelas
      { wch: 14 }, // NISN
      { wch: 18 }, // NIK
      { wch: 12 }, // L/P
      { wch: 16 }, // Tempat Lahir
      { wch: 15 }, // Tanggal Lahir
      { wch: 24 }, // Nama Ayah
      { wch: 24 }, // Nama Ibu
      { wch: 18 }, // HP/WA
      { wch: 32 }, // Alamat
      { wch: 15 }, // Sumber Data
      { wch: 16 }, // Status Siswa
      { wch: 15 }, // Status Berkas
      { wch: 11 }, // Total File
      { wch: 15 }, // KK
      { wch: 15 }, // Akta
      { wch: 15 }, // KTP Ortu
      { wch: 12 }, // Foto Anak
      { wch: 17 }, // Bukti Bayar
      { wch: 36 }, // Daftar Berkas
    ]
    XLSX.utils.book_append_sheet(wb, wsStudents, 'Data_Siswa_dan_Berkas')

    const wsSummary = XLSX.utils.json_to_sheet(summaryRows)
    wsSummary['!cols'] = [
      { wch: 5 },
      { wch: 26 },
      { wch: 14 },
      { wch: 16 },
      { wch: 16 },
      { wch: 18 },
      { wch: 12 },
      { wch: 24 },
    ]
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Rekap_Per_Kelas')

    const dateStr = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `${filenamePrefix}_${dateStr}.xlsx`)
    toast.success(`Berhasil mengunduh Excel (${rows.length} siswa beserta status berkas).`)
    return true
  } catch (err: any) {
    console.error('Export students Excel error:', err)
    toast.error('Gagal mengunduh Excel: ' + (err?.message || 'Terjadi kesalahan'))
    return false
  }
}

export interface ExportablePpdbRow {
  id: string
  student_name: string
  birth_date?: string | null
  status?: string | null
  payment_status?: string | null
  created_at?: string | null
  child_details?: Record<string, any> | null
  father_details?: Record<string, any> | null
  mother_details?: Record<string, any> | null
  berkas_info?: StudentBerkasInfo | null
  kelas_nama?: string | null
}

export function exportPpdbRecapToExcel(
  apps: ExportablePpdbRow[],
  filenamePrefix = 'Rekap_Keseluruhan_SPMB_dan_Berkas'
) {
  if (!apps || apps.length === 0) {
    toast.error('Tidak ada data pendaftar SPMB untuk diekspor ke Excel.')
    return false
  }

  try {
    let verifiedPayCount = 0
    let unverifiedPayCount = 0
    let hasPaymentProofCount = 0
    let lengkapCount = 0
    let sebagianCount = 0
    let belumCount = 0
    const statusMap = new Map<string, { total: number; adaBerkas: number; adaBuktiTransfer: number }>()

    const rows = apps.map((app, idx) => {
      const child = (app.child_details as Record<string, any>) || {}
      const father = (app.father_details as Record<string, any>) || {}
      const mother = (app.mother_details as Record<string, any>) || {}
      const isImport = Boolean(child.imported === true || child.import_date || child.imported === 'true')
      const berkas = app.berkas_info || EMPTY_BERKAS_INFO

      const isVerifiedPay = app.payment_status === 'Verified'
      if (isVerifiedPay) verifiedPayCount++
      else unverifiedPayCount++

      if (berkas.has_payment_proof) hasPaymentProofCount++
      if (berkas.status === 'lengkap') lengkapCount++
      else if (berkas.status === 'sebagian') sebagianCount++
      else belumCount++

      const stKey = app.status || 'Lainnya'
      const stInfo = statusMap.get(stKey) || { total: 0, adaBerkas: 0, adaBuktiTransfer: 0 }
      stInfo.total += 1
      if (berkas.total_files > 0) stInfo.adaBerkas += 1
      if (berkas.has_payment_proof) stInfo.adaBuktiTransfer += 1
      statusMap.set(stKey, stInfo)

      const docNames = [
        ...(berkas.has_payment_proof ? ['Bukti Transfer'] : []),
        ...berkas.document_types
          .filter((t) => t !== 'bukti_pembayaran')
          .map(formatDocumentTypeLabel),
      ]

      let jk = '-'
      if (child.jenis_kelamin === 'P' || child.jenis_kelamin === 'Perempuan') jk = 'Perempuan'
      else if (child.jenis_kelamin === 'L' || child.jenis_kelamin === 'Laki-laki') jk = 'Laki-laki'

      const kelasLabel =
        app.kelas_nama ||
        (child.kelompok ? `Kelompok ${child.kelompok}` : child.program || 'Belum Ada Kelas')

      return {
        No: idx + 1,
        'ID Pendaftaran': app.id.slice(0, 8).toUpperCase(),
        'Sumber Data': isImport ? 'Import Siswa' : 'PPDB Online',
        'Nama Calon Siswa': app.student_name || '-',
        Kelas: kelasLabel,
        NIK: child.nik ? String(child.nik) : '-',
        'Jenis Kelamin': jk,
        'Tanggal Lahir': formatDateID(app.birth_date || child.birth_date || child.tanggal_lahir),
        'Nama Orang Tua / Wali': child.parent_name || father.nama_ayah || mother.nama_ibu || '-',
        'No HP / WA': child.phone || father.hp_ayah || mother.hp_ibu || '-',
        Alamat: child.alamat || father.alamat_ayah || mother.alamat_ibu || '-',
        'Status Pendaftaran': app.status || '-',
        'Verifikasi Pembayaran': isVerifiedPay ? 'Terverifikasi (Lunas)' : 'Belum Verifikasi',
        'Status Berkas': berkas.label,
        'Total File': berkas.total_files,
        'Bukti Transfer': berkas.has_payment_proof ? 'Ada' : 'Belum',
        'Kartu Keluarga': berkas.has_kk ? 'Ada' : 'Belum',
        'Akta Kelahiran': berkas.has_akta ? 'Ada' : 'Belum',
        'KTP Orang Tua': berkas.has_ktp_ortu ? 'Ada' : 'Belum',
        'Foto Anak': berkas.has_foto_anak ? 'Ada' : 'Belum',
        'Daftar Berkas Tersimpan': docNames.length > 0 ? docNames.join(', ') : '-',
        'Tanggal Daftar': formatDateID(app.created_at),
      }
    })

    const summaryRows: Array<Record<string, string | number>> = [
      { Kategori: 'Total Seluruh Pendaftar', Jumlah: apps.length },
      { Kategori: 'Pembayaran Terverifikasi (Lunas)', Jumlah: verifiedPayCount },
      { Kategori: 'Pembayaran Belum Verifikasi', Jumlah: unverifiedPayCount },
      { Kategori: 'Memiliki Bukti Transfer', Jumlah: hasPaymentProofCount },
      { Kategori: 'Berkas Lengkap', Jumlah: lengkapCount },
      { Kategori: 'Berkas Sebagian (Minimal 1 File)', Jumlah: sebagianCount },
      { Kategori: 'Belum Ada Berkas Sama Sekali', Jumlah: belumCount },
      { Kategori: '', Jumlah: '' },
      { Kategori: '--- Rincian Per Status Pendaftaran ---', Jumlah: '' },
      ...Array.from(statusMap.entries())
        .sort((a, b) => b[1].total - a[1].total)
        .map(([statusName, info]) => ({
          Kategori: `${statusName} (Ada Berkas: ${info.adaBerkas} | Bukti Transfer: ${info.adaBuktiTransfer})`,
          Jumlah: info.total,
        })),
    ]

    const wb = XLSX.utils.book_new()
    const wsData = XLSX.utils.json_to_sheet(rows)
    wsData['!cols'] = [
      { wch: 5 },  // No
      { wch: 14 }, // ID
      { wch: 15 }, // Sumber
      { wch: 28 }, // Nama
      { wch: 22 }, // Kelas
      { wch: 18 }, // NIK
      { wch: 13 }, // JK
      { wch: 15 }, // Tgl Lahir
      { wch: 24 }, // Ortu
      { wch: 17 }, // HP
      { wch: 30 }, // Alamat
      { wch: 18 }, // Status Pendaftaran
      { wch: 22 }, // Verifikasi Pembayaran
      { wch: 15 }, // Status Berkas
      { wch: 11 }, // Total File
      { wch: 15 }, // Bukti Transfer
      { wch: 15 }, // KK
      { wch: 15 }, // Akta
      { wch: 15 }, // KTP Ortu
      { wch: 12 }, // Foto Anak
      { wch: 38 }, // Daftar Berkas
      { wch: 15 }, // Tgl Daftar
    ]
    XLSX.utils.book_append_sheet(wb, wsData, 'Rekap_Keseluruhan_SPMB')

    const wsSummary = XLSX.utils.json_to_sheet(summaryRows)
    wsSummary['!cols'] = [{ wch: 56 }, { wch: 14 }]
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan_Status')

    const dateStr = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `${filenamePrefix}_${dateStr}.xlsx`)
    toast.success(`Berhasil mengunduh Rekap Keseluruhan Excel (${rows.length} pendaftar).`)
    return true
  } catch (err: any) {
    console.error('Export PPDB overall recap Excel error:', err)
    toast.error('Gagal mengunduh Rekap Excel: ' + (err?.message || 'Terjadi kesalahan'))
    return false
  }
}
