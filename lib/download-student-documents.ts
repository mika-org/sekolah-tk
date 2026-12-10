'use client'

import { toast } from 'sonner'

export interface DownloadStudentDocumentsOptions {
  classId?: string
  status?: string
  scope?: 'students' | 'all'
  includePayments?: boolean
}

export async function downloadStudentDocumentsZip(options: DownloadStudentDocumentsOptions = {}) {
  const params = new URLSearchParams()
  if (options.classId && options.classId !== 'all') params.set('classId', options.classId)
  if (options.status && options.status !== 'all') params.set('status', options.status)
  if (options.scope) params.set('scope', options.scope)
  if (options.includePayments === false) params.set('includePayments', 'false')

  const query = params.toString()
  const url = `/api/admin/students/download-documents${query ? `?${query}` : ''}`

  const toastId = toast.loading('Menyiapkan arsip ZIP berkas siswa per kelas & nama...')

  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'include',
    })

    if (!response.ok) {
      let message = 'Gagal mengunduh berkas siswa.'
      try {
        const data = await response.json()
        if (data?.error) message = data.error
      } catch {
        // ignore JSON parse failure
      }
      toast.error(message, { id: toastId })
      return false
    }

    const blob = await response.blob()
    const totalFiles = response.headers.get('X-Total-Files')
    const totalStudents = response.headers.get('X-Total-Students')
    const disposition = response.headers.get('Content-Disposition') || ''
    const match = disposition.match(/filename="?([^"]+)"?/i)
    const filename = match?.[1] || `berkas_siswa_${new Date().toISOString().slice(0, 10)}.zip`

    const objectUrl = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.URL.revokeObjectURL(objectUrl)

    const summary =
      totalFiles && totalStudents
        ? `Berhasil mengunduh ${totalFiles} berkas dari ${totalStudents} siswa (dikelompokkan per kelas & nama).`
        : 'Berhasil mengunduh arsip berkas siswa.'
    toast.success(summary, { id: toastId })
    return true
  } catch (err: any) {
    console.error('Download ZIP error:', err)
    toast.error('Gagal mengunduh berkas: ' + (err?.message || 'Terjadi kesalahan jaringan'), {
      id: toastId,
    })
    return false
  }
}
