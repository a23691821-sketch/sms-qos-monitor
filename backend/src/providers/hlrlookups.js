const crypto = require("crypto");
const axios = require("axios");

/*
 * Client pour l'API HLR Lookup de hlr-lookups.com (https://www.hlr-lookups.com/en/api-docs).
 *
 * Usage ici : vérification PONCTUELLE, à la demande, d'un numéro (ex : un
 * client signale qu'un SMS n'arrive pas → on vérifie si le numéro existe,
 * s'il est joignable, sur quel réseau il est réellement, s'il est porté ou en
 * roaming). Pas d'appel automatique : chaque lookup est facturé.
 *
 * On utilise le endpoint SYNCHRONE POST /hlr-lookup (résultat directement
 * dans la réponse HTTP) : volumes très faibles, pas besoin du mode asynchrone
 * avec callback.
 *
 * Auth : "Digest" recommandée par le fournisseur — 3 en-têtes :
 *   X-Digest-Key       = clé API
 *   X-Digest-Timestamp = timestamp Unix (doit être à ±30 s de l'heure serveur)
 *   X-Digest-Signature = HMAC-SHA256 hex, clé = secret API, sur la chaîne
 *                        ENDPOINT_PATH + TIMESTAMP + METHOD + BODY
 * (ENDPOINT_PATH en minuscules et sans le préfixe /api/v2, ex : "/hlr-lookup").
 * Clé et secret viennent de variables d'environnement, jamais committées :
 * HLR_LOOKUPS_API_KEY, HLR_LOOKUPS_API_SECRET.
 */

const BASE_URL = "https://www.hlr-lookups.com/api/v2";

function credsConfigured() {
  return !!(process.env.HLR_LOOKUPS_API_KEY && process.env.HLR_LOOKUPS_API_SECRET);
}

function digestHeaders(endpointPath, method, body) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const payload = `${endpointPath.toLowerCase()}${timestamp}${method.toUpperCase()}${body || ""}`;
  const signature = crypto
    .createHmac("sha256", process.env.HLR_LOOKUPS_API_SECRET)
    .update(payload)
    .digest("hex");
  return {
    "X-Digest-Key": process.env.HLR_LOOKUPS_API_KEY,
    "X-Digest-Signature": signature,
    "X-Digest-Timestamp": timestamp,
  };
}

async function request(method, endpointPath, data) {
  if (!credsConfigured()) {
    throw new Error("HLR_LOOKUPS_API_KEY / HLR_LOOKUPS_API_SECRET non configurés (voir .env sur le serveur).");
  }
  // Le corps signé doit être EXACTEMENT celui envoyé : on sérialise nous-mêmes
  // plutôt que de laisser axios le faire.
  const body = data ? JSON.stringify(data) : "";
  const response = await axios({
    method,
    url: `${BASE_URL}${endpointPath}`,
    headers: {
      Accept: "application/json",
      ...(data ? { "Content-Type": "application/json" } : {}),
      ...digestHeaders(endpointPath, method, body),
    },
    data: data ? body : undefined,
    timeout: 30000,
  });
  return response.data;
}

// Format international attendu par l'API (+33612345678 ou 0033612345678).
// On retire espaces, points, tirets, parenthèses ; "00" initial → "+".
// Un numéro sans indicatif pays est refusé : on ne peut pas deviner le pays.
function normalizeMsisdn(input) {
  let s = String(input || "").trim().replace(/[\s.\-()\/]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (!/^\+[1-9]\d{6,14}$/.test(s)) return null;
  return s;
}

// POST /hlr-lookup — lookup synchrone d'un numéro.
async function lookup(msisdn) {
  return request("POST", "/hlr-lookup", { msisdn });
}

// GET /balance — crédit restant sur le compte (en EUR).
async function getBalance() {
  return request("GET", "/balance");
}

module.exports = { credsConfigured, normalizeMsisdn, lookup, getBalance };
