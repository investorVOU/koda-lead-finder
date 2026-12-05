import { loadConfig } from "../src/config.js";
import { connect } from "../src/db.js";
const c = loadConfig(); const db = connect(c.DATABASE_URL);
try {
  const security = (await db.query("SELECT count(*)::int AS tables,bool_and(relrowsecurity) AS all_rls FROM pg_class cl JOIN pg_namespace ns ON ns.oid=cl.relnamespace WHERE ns.nspname='client_agent' AND cl.relkind='r'")).rows[0];
  const role = (await db.query("SELECT current_user AS role,has_table_privilege(current_user,'public.profiles','SELECT') AS can_read_kodarai_profiles,has_schema_privilege(current_user,'public','CREATE') AS can_create_public")).rows[0];
  if (!security.all_rls || role.can_read_kodarai_profiles || role.can_create_public) throw new Error("Private database isolation check failed");
  console.log(JSON.stringify({ security, role,
    jobs: (await db.query("SELECT kind,state,count(*)::int AS count FROM jobs WHERE state<>'done' GROUP BY kind,state ORDER BY kind,state")).rows,
    discovery: (await db.query("SELECT b.city,b.industry,cs.state,count(*)::int AS businesses,sum(cs.contacts)::int AS contacts FROM businesses b LEFT JOIN contact_scrapes cs ON cs.business_id=b.id WHERE b.source='searxng' GROUP BY b.city,b.industry,cs.state")).rows,
    channels: (await db.query("SELECT channel,count(*)::int AS count FROM contacts GROUP BY channel ORDER BY channel")).rows,
  }));
} finally { await db.close(); }
