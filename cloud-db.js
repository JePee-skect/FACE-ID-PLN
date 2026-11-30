/**
 * PLN PUSHARLIS - Face ID Cloud Database Client (Supabase Cloud Sync)
 * Menggunakan database cloud yang sama persis dengan Web Visitor (https://visitor.hsse-pusharlis.id)
 * Bekerja langsung di browser (client-side) tanpa terhalang limit/permission file hosting Hostinger.
 */

const FaceIDCloud = {
  url: 'https://ngvvyvsyjucykuiqbsrr.supabase.co',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5ndnZ5dnN5anVjeWt1aXFic3JyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU1NTE3MjksImV4cCI6MjExMTEyNzcyOX0._Dz3au1jE0bYqkBve5-j2VKldfiFeIqbWBRBfy5FMGg',
  recordId: 'pln_faceid_main_storage_v1',

  async fetchAll() {
    try {
      const res = await fetch(`${this.url}/rest/v1/visitors?id=eq.${this.recordId}&select=*`, {
        method: 'GET',
        headers: {
          'apikey': this.key,
          'Authorization': `Bearer ${this.key}`,
          'Accept': 'application/json'
        }
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0 && data[0].perlu) {
        return JSON.parse(data[0].perlu);
      }
      return null;
    } catch (e) {
      console.warn('FaceIDCloud fetchAll gagal:', e);
      return null;
    }
  },

  async saveAll(payload) {
    try {
      const jsonString = JSON.stringify(payload);
      const row = {
        id: this.recordId,
        tgl: new Date().toISOString().split('T')[0],
        nama: 'PLN_FACE_ID_STORAGE',
        usaha: 'PT PLN PUSHARLIS',
        perlu: jsonString,
        status: 'Aktif'
      };

      const res = await fetch(`${this.url}/rest/v1/visitors`, {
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
      console.warn('FaceIDCloud saveAll gagal:', e);
      return false;
    }
  }
};

window.FaceIDCloud = FaceIDCloud;
