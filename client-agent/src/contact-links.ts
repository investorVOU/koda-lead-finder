export function isBusinessSocial(input: string) {
  try {
    const u = new URL(input);
    if (!/^(www\.)?(facebook|instagram|linkedin|twitter|x|tiktok|youtube)\.com$/.test(u.hostname)) return false;
    return u.pathname.length > 1 && !/(^|\/)(privacy|terms|policies|policy|cookies|cookie|help|intent|share|sharer|login|search|hashtag|plugins|dialog)(\/|\.|$)/i.test(u.pathname);
  } catch { return false; }
}
