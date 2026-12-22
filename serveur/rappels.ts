import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ORIGINE = "https://djamila75.github.io";
const CORS = { "Access-Control-Allow-Origin": ORIGINE, "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const rep = (corps: unknown, status = 200) => new Response(JSON.stringify(corps), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function lire(cle: string) {
  const { data, error } = await db.from("mya_config").select("valeur").eq("cle", cle).maybeSingle();
  if (error) throw error;
  return data?.valeur as string | undefined;
}
// Clés d'envoi créées au premier appel, gardées dans une table inaccessible au public.
async function vapid() {
  let v = await lire("vapid");
  if (!v) {
    await db.from("mya_config").upsert({ cle: "vapid", valeur: JSON.stringify(webpush.generateVAPIDKeys()) }, { onConflict: "cle", ignoreDuplicates: true });
    v = await lire("vapid");
  }
  const k = JSON.parse(v!);
  webpush.setVapidDetails("https://djamila75.github.io/MonAssistant/", k.publicKey, k.privateKey);
  return k.publicKey as string;
}
const hacher = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
// On n'envoie qu'aux services de notification des navigateurs.
function abonnementValide(a: any) {
  try {
    const u = new URL(a.endpoint);
    return u.protocol === "https:" && /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/.test(u.hostname) && !!a.keys?.p256dh && !!a.keys?.auth;
  } catch { return false; }
}
const pousser = (abonnement: any, titre: string, corps: string) => webpush.sendNotification(abonnement, JSON.stringify({ titre, corps }), { TTL: 900, urgency: "high" });

async function envoyer() {
  const t = Date.now();
  const { data, error } = await db.from("mya_rappels").update({ envoye_le: new Date().toISOString() })
    .is("envoye_le", null).lte("debut", new Date(t + 10 * 60000).toISOString()).gt("debut", new Date(t - 5 * 60000).toISOString())
    .select("appareil_id,titre,debut");
  if (error) throw error;
  let envoyes = 0;
  for (const r of data ?? []) {
    const { data: a } = await db.from("mya_appareils").select("abonnement").eq("id", r.appareil_id).maybeSingle();
    if (!a) continue;
    const heure = new Date(r.debut).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
    try { await pousser(a.abonnement, r.titre, "Commence à " + heure); envoyes++; }
    catch (e: any) {
      console.error("envoi", e?.statusCode, e?.message);
      if (e?.statusCode === 404 || e?.statusCode === 410) await db.from("mya_appareils").delete().eq("id", r.appareil_id);
    }
  }
  await db.from("mya_rappels").delete().lt("debut", new Date(t - 2 * 86400000).toISOString());
  return envoyes;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return rep({ erreur: "méthode" }, 405);
  try {
    const b = await req.json();
    if (b.action === "cle") return rep({ cle: await vapid() });
    if (b.action === "envoyer") {
      if (req.headers.get("x-cron-secret") !== await lire("cron_secret")) return rep({ erreur: "refusé" }, 401);
      await vapid();
      return rep({ envoyes: await envoyer() });
    }
    const { id, secret } = b;
    if (!/^[0-9a-f-]{36}$/.test(id ?? "") || typeof secret !== "string" || secret.length < 32) return rep({ erreur: "appareil" }, 400);
    const empreinte = await hacher(secret);
    const { data: connu } = await db.from("mya_appareils").select("secret_hash,abonnement").eq("id", id).maybeSingle();
    if (connu && connu.secret_hash !== empreinte) return rep({ erreur: "refusé" }, 401);
    if (b.action === "supprimer") {
      if (connu) await db.from("mya_appareils").delete().eq("id", id);
      return rep({ ok: true });
    }
    if (b.action === "test") {
      if (!connu) return rep({ erreur: "inconnu" }, 404);
      await vapid();
      await pousser(connu.abonnement, "My Assistant", "Les notifications fonctionnent.");
      return rep({ ok: true });
    }
    if (b.action !== "sync" || !abonnementValide(b.abonnement) || !Array.isArray(b.rappels)) return rep({ erreur: "demande" }, 400);
    if (!connu) {
      const { count } = await db.from("mya_appareils").select("id", { count: "exact", head: true });
      if ((count ?? 0) >= 5) return rep({ erreur: "trop d'appareils" }, 403);
    }
    let r = await db.from("mya_appareils").upsert({ id, secret_hash: empreinte, abonnement: b.abonnement });
    if (r.error) throw r.error;
    const lignes = b.rappels.slice(0, 200).filter((x: any) => !isNaN(Date.parse(x.debut)) && Date.parse(x.debut) > Date.now())
      .map((x: any) => ({ appareil_id: id, tache_id: String(x.id).slice(0, 40), titre: String(x.titre).slice(0, 120), debut: new Date(x.debut).toISOString() }));
    if (lignes.length) { r = await db.from("mya_rappels").upsert(lignes, { onConflict: "appareil_id,tache_id,debut" }); if (r.error) throw r.error; }
    const garder = new Set(lignes.map((l: any) => l.tache_id + "|" + Date.parse(l.debut)));
    const { data: actuels } = await db.from("mya_rappels").select("tache_id,debut").eq("appareil_id", id).gt("debut", new Date().toISOString());
    for (const x of actuels ?? []) if (!garder.has(x.tache_id + "|" + Date.parse(x.debut))) await db.from("mya_rappels").delete().match({ appareil_id: id, tache_id: x.tache_id, debut: x.debut });
    return rep({ ok: true, programmes: lignes.length });
  } catch (e: any) {
    console.error(e?.message ?? e);
    return rep({ erreur: "serveur" }, 500);
  }
});
