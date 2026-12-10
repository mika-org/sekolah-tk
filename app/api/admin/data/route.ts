import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/database/server'
import { requestHasRole } from '@/lib/auth/request'
import { computeStudentBerkasInfo, EMPTY_BERKAS_INFO } from '@/lib/student-documents-status'

// Generic admin data fetch endpoint
// Query params:
// - table: name of table or join alias
// - limit: number of rows (default 200)
// - orderBy: column name (optional)
// - ascending: 'true' | 'false' (default false)

export async function GET(req: NextRequest) {
  try {
    if (!await requestHasRole(req, ['super_admin', 'admin'])) {
      return NextResponse.json({ error: 'Tidak memiliki izin.' }, { status: 403 })
    }
    const { searchParams } = new URL(req.url)
    const table = searchParams.get('table')
    const limit = parseInt(searchParams.get('limit') || '200')
    const requestedOrderBy = searchParams.get('orderBy')
    const ascending = searchParams.get('ascending') === 'true'

    if (!table) {
      return NextResponse.json({ error: 'table param required' }, { status: 400 })
    }

    const supabase = createAdminClient()

    let query: any

    // Special queries with joins
    if (table === 'payments_tk') {
      query = supabase
        .from('payments_tk')
        .select('*, ppdb_tk(student_name)')
        .order(requestedOrderBy || 'created_at', { ascending })
        .limit(limit)
    } else if (table === 'teachers_tk_with_users') {
      query = supabase
        .from('teachers_tk')
        .select('*, users_tk(username, email, initial_password)')
        .order(requestedOrderBy || 'nama', { ascending: true })
        .limit(limit)
    } else if (table === 'classes_tk_with_teachers') {
      query = supabase
        .from('classes_tk')
        .select('*, teachers_tk(nama), teachers2_tk(nama)')
        .order(requestedOrderBy || 'nama', { ascending: true })
        .limit(limit)
    } else if (table === 'students_tk_with_classes') {
      query = supabase
        .from('students_tk')
        .select('*, classes_tk(nama), parents_tk(*)')
        .order(requestedOrderBy || 'nama', { ascending: true })
        .limit(limit)
    } else if (table === 'materials_tk_with_classes') {
      query = supabase
        .from('materials_tk')
        .select('*, classes_tk(nama), teachers_tk(nama)')
        .order(requestedOrderBy || 'created_at', { ascending })
        .limit(limit)
    } else if (table === 'schedules_tk_with_classes') {
      query = supabase
        .from('schedules_tk')
        .select('*, classes_tk(nama)')
        .order(requestedOrderBy || 'day', { ascending: true })
        .limit(limit)
    } else {
      // Map of valid tables and their default fallback order column
      const tableOrderDefaults: Record<string, string> = {
        users_tk: 'created_at',
        teachers_tk: 'nama',
        classes_tk: 'nama',
        students_tk: 'nama',
        parents_tk: 'id',
        ppdb_tk: 'created_at',
        ppdb_documents_tk: 'id',
        galleries_tk: 'created_at',
        testimonials_tk: 'id',
        announcements_tk: 'id',
        payments_tk: 'id',
        attendance_tk: 'date',
        grades_tk: 'id',
        activity_logs_tk: 'created_at',
        chats_tk: 'created_at',
        materials_tk: 'created_at',
        schedules_tk: 'id',
        settings_tk: 'updated_at',
      }

      if (!(table in tableOrderDefaults)) {
        return NextResponse.json({ error: `Invalid table parameter: '${table}'` }, { status: 400 })
      }

      const sortColumn = requestedOrderBy || tableOrderDefaults[table]

      try {
        query = supabase
          .from(table as any)
          .select('*')
          .order(sortColumn, { ascending })
          .limit(limit)
      } catch (err: any) {
        return NextResponse.json({ error: 'Query build error: ' + err.message }, { status: 400 })
      }
    }

    const { data, error } = await query

    if (error) {
      console.error(`[API /api/admin/data] Supabase error for '${table}':`, error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    if (table === 'students_tk_with_classes' && data) {
      const [{ data: ppdbList }, { data: docsList }, { data: paymentsList }] = await Promise.all([
        supabase.from('ppdb_tk').select('id, student_name, child_details'),
        supabase.from('ppdb_documents_tk').select('ppdb_id, type, file_url'),
        supabase.from('payments_tk').select('ppdb_id, proof'),
      ])

      const docsByPpdb = new Map<string, Array<{ type?: string | null; file_url?: string | null }>>()
      if (docsList) {
        for (const doc of docsList as any[]) {
          if (!doc.ppdb_id) continue
          const arr = docsByPpdb.get(doc.ppdb_id) || []
          arr.push(doc)
          docsByPpdb.set(doc.ppdb_id, arr)
        }
      }

      const paymentsByPpdb = new Map<string, Array<{ proof?: string | null }>>()
      if (paymentsList) {
        for (const pay of paymentsList as any[]) {
          if (!pay.ppdb_id || !pay.proof) continue
          const arr = paymentsByPpdb.get(pay.ppdb_id) || []
          arr.push(pay)
          paymentsByPpdb.set(pay.ppdb_id, arr)
        }
      }

      type PpdbSummary = {
        id: string
        isImport: boolean
        importDate?: string
        berkas_info: ReturnType<typeof computeStudentBerkasInfo>
      }

      const ppdbMap = new Map<string, PpdbSummary>()
      if (ppdbList) {
        for (const p of ppdbList as any[]) {
          const cd = (p.child_details as any) || {}
          const isImp = Boolean(cd.imported === true || cd.import_date || cd.imported === 'true')
          const berkas_info = computeStudentBerkasInfo(
            docsByPpdb.get(p.id) || [],
            paymentsByPpdb.get(p.id) || []
          )
          const entry: PpdbSummary = {
            id: p.id,
            isImport: isImp,
            importDate: cd.import_date,
            berkas_info,
          }

          const keyName = (p.student_name || '').trim().toLowerCase()
          if (keyName) {
            const existing = ppdbMap.get(keyName)
            if (!existing || berkas_info.total_files > existing.berkas_info.total_files) {
              ppdbMap.set(keyName, entry)
            }
          }
          if (cd.nik) {
            const keyNik = String(cd.nik).trim()
            const existing = ppdbMap.get(keyNik)
            if (!existing || berkas_info.total_files > existing.berkas_info.total_files) {
              ppdbMap.set(keyNik, entry)
            }
          }
        }
      }

      const enriched = (data as any[]).map((student: any) => {
        const byNik = student.nik ? ppdbMap.get(String(student.nik).trim()) : null
        const byName = student.nama ? ppdbMap.get(student.nama.trim().toLowerCase()) : null
        const match = byNik || byName
        const source = match ? (match.isImport ? 'import' : 'ppdb') : 'manual'
        return {
          ...student,
          source,
          import_date: match?.importDate || null,
          berkas_info: match?.berkas_info || EMPTY_BERKAS_INFO,
        }
      })
      return NextResponse.json({ data: enriched })
    }

    return NextResponse.json({ data: data || [] })
  } catch (err: any) {
    console.error('[API /api/admin/data] Catch error:', err)
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 })
  }
}

