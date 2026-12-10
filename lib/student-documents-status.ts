export type BerkasStatus = 'lengkap' | 'sebagian' | 'belum'

export interface StudentBerkasInfo {
  status: BerkasStatus
  label: string
  document_count: number
  payment_proof_count: number
  total_files: number
  document_types: string[]
  has_kk: boolean
  has_akta: boolean
  has_ktp_ortu: boolean
  has_foto_anak: boolean
  has_payment_proof: boolean
}

export const DOCUMENT_TYPE_LABELS: Record<string, string> = {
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

export function formatDocumentTypeLabel(type: string): string {
  const normalized = (type || '').trim().toLowerCase()
  return DOCUMENT_TYPE_LABELS[normalized] || type
}

export function computeStudentBerkasInfo(
  documents: Array<{ type?: string | null; file_url?: string | null }> = [],
  payments: Array<{ proof?: string | null }> = []
): StudentBerkasInfo {
  const validDocs = documents.filter((d) => Boolean(d?.file_url))
  const validPayments = payments.filter((p) => Boolean(p?.proof))

  const normalizedTypes = Array.from(
    new Set(validDocs.map((d) => (d.type || '').trim().toLowerCase()).filter(Boolean))
  )

  const has_kk = normalizedTypes.includes('kk')
  const has_akta = normalizedTypes.includes('akta')
  const has_ktp_ortu =
    normalizedTypes.includes('ktp_ortu') ||
    normalizedTypes.includes('ktp_ayah') ||
    normalizedTypes.includes('ktp_ibu')
  const has_foto_anak = normalizedTypes.includes('foto_anak')
  const has_payment_proof = validPayments.length > 0 || normalizedTypes.includes('bukti_pembayaran')

  const document_count = validDocs.length
  const payment_proof_count = validPayments.length
  const total_files = document_count + payment_proof_count

  let status: BerkasStatus = 'belum'
  let label = 'Belum Ada'

  if (has_akta && has_ktp_ortu && (has_kk || has_foto_anak || document_count >= 3)) {
    status = 'lengkap'
    label = 'Lengkap'
  } else if (total_files > 0) {
    status = 'sebagian'
    label = 'Sebagian'
  }

  return {
    status,
    label,
    document_count,
    payment_proof_count,
    total_files,
    document_types: normalizedTypes,
    has_kk,
    has_akta,
    has_ktp_ortu,
    has_foto_anak,
    has_payment_proof,
  }
}

export const EMPTY_BERKAS_INFO: StudentBerkasInfo = computeStudentBerkasInfo([], [])
