const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      ...CORS_HEADERS
    }
  });
}

function resolveGoogleDocExportTarget(rawInput) {
  const input = String(rawInput || "").trim();
  if (!input) return null;

  // Published-to-web URL: https://docs.google.com/document/d/e/2PACX-.../pub
  const pubMatch = input.match(
    /^https?:\/\/docs\.google\.com\/document\/d\/e\/([a-zA-Z0-9_-]{10,160})(?:\/|$|\?|#)/i
  );
  if (pubMatch) {
    return {
      docId: `e/${pubMatch[1]}`,
      exportUrl: `https://docs.google.com/document/d/e/${pubMatch[1]}/pub`
    };
  }

  // Standard Google Docs URL: https://docs.google.com/document/d/<DOC_ID>/edit...
  const stdMatch = input.match(
    /^https?:\/\/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$|\?|#)/i
  );
  if (stdMatch) {
    return {
      docId: stdMatch[1],
      exportUrl: `https://docs.google.com/document/d/${stdMatch[1]}/export?format=html`
    };
  }

  // Allow pasting bare Google Doc ID directly
  if (/^[a-zA-Z0-9_-]{20,120}$/.test(input)) {
    return {
      docId: input,
      exportUrl: `https://docs.google.com/document/d/${input}/export?format=html`
    };
  }

  return null;
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  const reqUrl = new URL(request.url);
  const rawDocUrl = reqUrl.searchParams.get("url") || "";
  const target = resolveGoogleDocExportTarget(rawDocUrl);

  if (!target) {
    return jsonResponse(
      {
        error:
          "Link Google Doc không hợp lệ. Hãy dán link dạng https://docs.google.com/document/d/.../edit"
      },
      400
    );
  }

  const abortCtrl = new AbortController();
  const timeoutId = setTimeout(() => abortCtrl.abort(), 15000);
  const onParentAbort = () => abortCtrl.abort();
  if (request.signal) {
    if (request.signal.aborted) abortCtrl.abort();
    else request.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    const upstream = await fetch(target.exportUrl, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
      signal: abortCtrl.signal,
      headers: {
        "Cache-Control": "no-cache",
        "User-Agent": "ChamWritingAI/1.0"
      }
    });

    const finalUrl = upstream.url || "";
    const isAuthRedirect =
      finalUrl.includes("accounts.google.com") || finalUrl.includes("ServiceLogin");

    if (isAuthRedirect || upstream.status === 401 || upstream.status === 403) {
      return jsonResponse(
        {
          error:
            "Không đọc được Google Doc (đang bị giới hạn quyền). Hãy mở Chia sẻ → 'Bất kỳ ai có liên kết đều có thể xem' (Anyone with the link: Viewer)."
        },
        403
      );
    }

    if (upstream.status === 404) {
      return jsonResponse(
        { error: "Không tìm thấy Google Doc này. Hãy kiểm tra lại link." },
        404
      );
    }

    if (!upstream.ok) {
      return jsonResponse(
        { error: `Google Docs trả về lỗi HTTP ${upstream.status}.` },
        502
      );
    }

    const html = await upstream.text();
    if (html.includes("ServiceLogin") || html.includes("accounts.google.com/v3/signin")) {
      return jsonResponse(
        {
          error:
            "Google Doc đang yêu cầu đăng nhập. Hãy bật chế độ Chia sẻ 'Bất kỳ ai có liên kết đều có thể xem'."
        },
        403
      );
    }

    return jsonResponse({
      docId: target.docId,
      html,
      fetchedAt: Date.now()
    });
  } catch (err) {
    if (err && err.name === "AbortError") {
      return jsonResponse({ error: "Hết thời gian kết nối Google Docs (15s)." }, 504);
    }
    console.error("[fetch-doc] Failed to fetch Google Doc:", err);
    return jsonResponse(
      { error: "Không thể kết nối tới Google Docs lúc này. Vui lòng thử lại." },
      502
    );
  } finally {
    clearTimeout(timeoutId);
    if (request.signal) {
      request.signal.removeEventListener("abort", onParentAbort);
    }
  }
}
