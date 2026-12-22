const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://kwrliixcdmjyuurjucrc.supabase.co";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt3cmxpaXhjZG1qeXV1cmp1Y3JjIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5MTkxMzM3NiwiZXhwIjoyMTA3NDg5Mzc2fQ.VNoM0lFKOjsAoITMI40B7XSKc3tVDxX4MO_k7dln5jI";

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

async function inspectQuotes() {
  const { data } = await supabase.from('quotations').select('*').in('quotation_number', ['SS-2026-2043', 'SS-2026-2051']);
  data.forEach(q => {
    console.log(`\n================== QUOTE ${q.quotation_number} ==================`);
    console.log(`ID: ${q.id}`);
    console.log(`Status: ${q.status}`);
    console.log(`Client:`, q.client);
    console.log(`Created: ${q.created_at}, Updated: ${q.updated_at}`);
    (q.events || []).forEach(evt => {
      console.log(`\n  Event: "${evt.name}", Date: "${evt.eventDate}", Timing: "${evt.timing}"`);
      (evt.services || []).forEach(srv => {
        console.log(`    Service: ${srv.serviceName} (qty: ${srv.quantity})`);
        (srv.crewBreakdown || []).forEach((c, idx) => {
          console.log(`      Crew #${idx + 1}: ${c.name} | cost: ${c.cost} | role: ${c.role}`);
        });
      });
    });
  });
}

inspectQuotes();
