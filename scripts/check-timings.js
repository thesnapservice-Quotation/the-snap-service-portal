const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://kwrliixcdmjyuurjucrc.supabase.co";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt3cmxpaXhjZG1qeXV1cmp1Y3JjIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5MTkxMzM3NiwiZXhwIjoyMTA3NDg5Mzc2fQ.VNoM0lFKOjsAoITMI40B7XSKc3tVDxX4MO_k7dln5jI";

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

async function checkTimings() {
  const { data } = await supabase.from('quotations').select('events, full_data');
  const timings = new Set();
  data.forEach(r => {
    const events = r.events || r.full_data?.events || [];
    events.forEach(e => {
      if (e.timing !== undefined) {
        timings.add(String(e.timing));
      }
    });
  });
  console.log('Unique event timings found in Supabase:');
  console.log([...timings]);
}

checkTimings();
