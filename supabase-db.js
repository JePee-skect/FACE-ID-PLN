/**
 * PLN PUSHARLIS - Face ID Dedicated Supabase Cloud Database Client
 * Project Khusus Face ID: https://jskazjdgoyzlktyjnepp.supabase.co
 * 100% Terpisah & Mandiri (Bukan Database Visitor)
 */

const FaceIDSupabase = {
  url: 'https://jskazjdgoyzlktyjnepp.supabase.co',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Impza2F6amRnb3l6bGt0eWpuZXBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwMDYwMzUsImV4cCI6MjExMTU4MjAzNX0.dSKiWirBCwXkSZMjFCtdhEMsDFExgNZDIgNID_kso-Y',
  table: 'face_id_data',
  docId: 'main_storage',

  // Mengambil data dari cloud Supabase
  async fetchAll() {
    try {
      const res = await fetch(`${this.url}/rest/v1/${this.table}?id=eq.${this.docId}&select=*`, {
        method: 'GET',
        headers: {
          'apikey': this.key,
          'Authorization': `Bearer ${this.key}`,
          'Accept': 'application/json'
        }
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0 && data[0].payload) {
        return typeof data[0].payload === 'string' ? JSON.parse(data[0].payload) : data[0].payload;
      }
      return null;
    } catch (e) {
      console.warn('FaceIDSupabase fetchAll gagal:', e);
      return null;
    }
  },

  // Menyimpan data (employees, records, settings) ke cloud Supabase
  async saveAll(payload) {
    try {
      const row = {
        id: this.docId,
        updated_at: new Date().toISOString(),
        payload: payload
      };

      const res = await fetch(`${this.url}/rest/v1/${this.table}`, {
        method: 'POST',
        headers: {
          'apikey': this.key,
          'Authorization': `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=representation'
        },
        body: JSON.stringify(row)
      });
      if (!res.ok) return false;
      const resData = await res.json();
      return Array.isArray(resData) && resData.length > 0;
    } catch (e) {
      console.warn('FaceIDSupabase saveAll gagal:', e);
      return false;
    }
  }
};

window.FaceIDSupabase = FaceIDSupabase;
