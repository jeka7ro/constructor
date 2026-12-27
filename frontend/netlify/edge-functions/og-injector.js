const _tenantCache = new Map();
const CACHE_TTL_OK_MS = 10 * 60 * 1000;   // 10 min for valid tenants
const CACHE_TTL_MISS_MS = 5 * 60 * 1000;  // 5 min for 404 misses
const RESERVED_SUBDOMAINS = new Set(["www", "app", "admin", "master", "pontaj", "api"]);
// Only social/messaging link-preview bots need server-side OG meta injection;
// real browsers hydrate title/favicon via React, and generic scanners make 0 Railway calls.
const SOCIAL_PREVIEW_UA_RE = /(whatsapp|facebookexternalhit|facebot|twitterbot|linkedinbot|slackbot|telegrambot|discordbot|skypeuripreview|viber|snapchat|applebot|imessage|embedly|pinterest|vkshare)/i;
const SCANNER_PATH_RE = /(\/wp-|\/xmlrpc|\/\.env|\/\.git|\/phpmyadmin|\/cgi-bin|\/vendor\/|\/config\.php)/i;

export default async (request, context) => {
  const url = new URL(request.url);

  // Only intercept HTML requests (skip assets, API, scanner paths)
  if ((url.pathname.includes('.') && !url.pathname.endsWith('.html')) || SCANNER_PATH_RE.test(url.pathname)) {
    return context.next();
  }

  // Skip Railway calls unless the requester is a social/chat link-preview bot
  const ua = request.headers.get("user-agent") || "";
  if (!SOCIAL_PREVIEW_UA_RE.test(ua)) {
    return context.next();
  }

  const response = await context.next();

  // Only intercept successful HTML responses
  if (!response.headers.get("content-type")?.includes("text/html")) {
    return response;
  }
  
  try {
    const rawHost = (request.headers.get("host") || url.host || "").split(":")[0].toLowerCase().trim();
    const hostParts = rawHost.split(".").filter(Boolean);

    // Skip apex domains (e.g. pontaj.app), preview hosts, and reserved subdomains -> 0 Railway calls
    if (
      hostParts.length < 3 ||
      rawHost.endsWith(".netlify.app") ||
      rawHost.endsWith(".railway.app") ||
      rawHost.endsWith(".localhost")
    ) {
      return response;
    }

    const subdomain = hostParts[0];
    if (!subdomain || RESERVED_SUBDOMAINS.has(subdomain) || !/^[a-z0-9-]+$/.test(subdomain)) {
      return response;
    }

    const now = Date.now();
    const cached = _tenantCache.get(subdomain);
    let data = null;

    if (cached && cached.expiresAt > now) {
      data = cached.data;
    } else {
      const apiUrl = `https://cmr.up.railway.app/api/public/tenant-config?slug=${encodeURIComponent(subdomain)}`;
      const apiRes = await fetch(apiUrl);
      if (apiRes.ok) {
        data = await apiRes.json();
        if (_tenantCache.size > 50) _tenantCache.clear();
        _tenantCache.set(subdomain, { data, expiresAt: now + CACHE_TTL_OK_MS });
      } else if (apiRes.status === 404) {
        if (_tenantCache.size > 50) _tenantCache.clear();
        _tenantCache.set(subdomain, { data: null, expiresAt: now + CACHE_TTL_MISS_MS });
      }
    }

    if (data) {
      
      let html = await response.text();
      
      const tName = data.name || (subdomain === 'davidechape' ? 'Davide Chape' : 'SmartDevize');
      const tDesc = (data.slug === 'davidechape' || subdomain === 'davidechape')
        ? 'Chape fluide, chape traditionnelle & isolation en Belgique'
        : `Portail & Gestion en ligne - ${tName}`;

      // Inject title
      html = html.replace(/<title>.*?<\/title>/gi, `<title>${tName}</title>`);
      html = html.replace(/<meta property="og:title" content=".*?"\s*\/?>/gi, `<meta property="og:title" content="${tName}" />`);
      
      // Inject description
      html = html.replace(/<meta name="description" content=".*?"\s*\/?>/gi, `<meta name="description" content="${tDesc}" />`);
      html = html.replace(/<meta property="og:description" content=".*?"\s*\/?>/gi, `<meta property="og:description" content="${tDesc}" />`);

      // Inject favicon, apple-touch-icon & og:image
      const iconUrl = data.favicon_url || data.logo_url;
      if (iconUrl) {
        let finalIconUrl = iconUrl;
        if (!finalIconUrl.startsWith('http')) {
           finalIconUrl = `https://cmr.up.railway.app${finalIconUrl.startsWith('/') ? '' : '/'}${finalIconUrl}`;
        }
        const mimeType = finalIconUrl.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
        html = html.replace(/<link rel="icon"[^>]*>/gi, `<link rel="icon" type="${mimeType}" href="${finalIconUrl}" />`);
        html = html.replace(/<link rel="apple-touch-icon"[^>]*>/gi, `<link rel="apple-touch-icon" href="${finalIconUrl}" />`);
        html = html.replace(/<meta property="og:image" content=".*?"\s*\/?>/gi, `<meta property="og:image" content="${finalIconUrl}" />`);
      }
      
      return new Response(html, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers
      });
    }
  } catch (error) {
    console.error("OG Injection Error:", error);
  }
  
  // Fallback to original response if anything fails
  return response;
};
