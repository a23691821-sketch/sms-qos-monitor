const express = require("express");
const db = require("./../db");
const hlr = require("./../providers/hlrlookups");

const router = express.Router();

// Même garde que testsms-api.js : chaque lookup est facturé, donc clé admin
// exigée en plus de la session dashboard.
function requireAdmin(req, res, next) {
  const key = req.header("x-admin-key");
  if (key !== process.env.ADMIN_API_KEY) return res.status(401).json({ error: "clé admin invalide" });
  next();
}
router.use(requireAdmin);

// Un numéro déjà vérifié il y a moins de HLR_CACHE_MINUTES n'est pas
// re-facturé : on renvoie le résultat enregistré (sauf "force").
function cacheMinutes() {
  const n = parseInt(process.env.HLR_CACHE_MINUTES || "60", 10);
  return Number.isFinite(n) && n >= 0 ? n : 60;
}

function errorMessage(err) {
  const data = err.response?.data;
  if (data && Array.isArray(data.errors) && data.errors.length) return data.errors.join(" ; ");
  return String(data?.message || data?.error || err.message || err);
}

function toRow(r) {
  return {
    ...r,
    is_ported: r.is_ported == null ? null : !!r.is_ported,
    is_roaming: r.is_roaming == null ? null : !!r.is_roaming,
    raw_response: undefined,
  };
}

router.get("/status", (req, res) => {
  res.json({ configured: hlr.credsConfigured(), cacheMinutes: cacheMinutes(), routes: hlr.availableRoutes() });
});

router.get("/balance", async (req, res) => {
  try {
    res.json(await hlr.getBalance());
  } catch (err) {
    console.error("[hlr] GET /balance erreur:", err.response?.status, JSON.stringify(err.response?.data) || err.message);
    res.status(502).json({ error: errorMessage(err) });
  }
});

router.get("/lookups", (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || "50", 10) || 50, 500);
  const rows = db.prepare(`SELECT * FROM hlr_lookups ORDER BY id DESC LIMIT ?`).all(limit);
  res.json(rows.map(toRow));
});

// Body : { msisdn, force?, context?, route? } — context = d'où vient la
// demande (ex : "test #123"), purement informatif pour l'historique ;
// route = route HLR forcée (absente = automatique).
router.post("/lookup", async (req, res) => {
  const { msisdn: rawMsisdn, force, context } = req.body || {};
  const msisdn = hlr.normalizeMsisdn(rawMsisdn);
  if (!msisdn) {
    return res.status(400).json({ error: "Numéro invalide : format international attendu (ex : +33612345678)." });
  }
  const route = req.body?.route ? String(req.body.route).trim().toUpperCase() : null;
  if (route && !/^[A-Z0-9]{3}$/.test(route)) {
    return res.status(400).json({ error: "Route invalide (3 caractères, ex : IP1)." });
  }
  if (!hlr.credsConfigured()) {
    return res.status(503).json({ error: "Vérification HLR désactivée : HLR_LOOKUPS_API_KEY / HLR_LOOKUPS_API_SECRET absents du .env." });
  }

  const minutes = cacheMinutes();
  if (!force && !route && minutes > 0) {
    const since = new Date(Date.now() - minutes * 60 * 1000).toISOString();
    const cached = db
      .prepare(`SELECT * FROM hlr_lookups WHERE msisdn = ? AND created_at >= ? AND processing_status = 'COMPLETED' ORDER BY id DESC LIMIT 1`)
      .get(msisdn, since);
    if (cached) return res.json({ ...toRow(cached), cached: true });
  }

  let r;
  try {
    r = await hlr.lookup(msisdn, route);
  } catch (err) {
    console.error("[hlr] POST /lookup erreur:", err.response?.status, JSON.stringify(err.response?.data) || err.message);
    return res.status(502).json({ error: errorMessage(err) });
  }

  const info = db
    .prepare(`
      INSERT INTO hlr_lookups (
        msisdn, provider_lookup_id, connectivity_status, processing_status, mccmnc,
        original_network, original_country, is_ported, ported_network,
        is_roaming, roaming_network, roaming_country, data_source,
        error_description, cost, context, raw_response, created_at, route
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      msisdn,
      r.id || null,
      r.connectivity_status || null,
      r.processing_status || null,
      r.mccmnc || null,
      r.original_network_name || null,
      r.original_country_name || null,
      r.is_ported == null ? null : r.is_ported ? 1 : 0,
      r.ported_network_name || null,
      r.is_roaming == null ? null : r.is_roaming ? 1 : 0,
      r.roaming_network_name || null,
      r.roaming_country_name || null,
      r.data_source || null,
      r.error_description || null,
      r.cost != null && r.cost !== "" ? Number(r.cost) : null,
      context ? String(context).slice(0, 200) : null,
      JSON.stringify(r),
      new Date().toISOString(),
      r.route || route || null
    );

  const row = db.prepare(`SELECT * FROM hlr_lookups WHERE id = ?`).get(info.lastInsertRowid);
  res.json({ ...toRow(row), cached: false });
});

module.exports = router;
