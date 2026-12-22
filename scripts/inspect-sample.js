const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://kwrliixcdmjyuurjucrc.supabase.co";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt3cmxpaXhjZG1qeXV1cmp1Y3JjIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5MTkxMzM3NiwiZXhwIjoyMTA3NDg5Mzc2fQ.VNoM0lFKOjsAoITMI40B7XSKc3tVDxX4MO_k7dln5jI";

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

async function inspectRow() {
  const { data, error } = await supabase.from('quotations').select('*').limit(3);
  if (error) {
    console.error(error);
    return;
  }
  data.forEach((row, idx) => {
    console.log(`\n--- Row ${idx + 1} ---`);
    console.log('Columns:', Object.keys(row));
    console.log('quotation_number:', row.quotation_number);
    let parsedData = row.data;
    if (typeof parsedData === 'string') {
      try { parsedData = JSON.parse(parsedData); } catch(e) {}
    }
    console.log('events count:', parsedData?.events?.length);
    if (parsedData?.events && parsedData.events.length > 0) {
      console.log('sample event:', JSON.stringify(parsedData.events[0], null, 2));
    }
  });
}

inspectRow();
