"""Email bodies. Every dynamic value is HTML-escaped; there is no user-supplied markup."""
from html import escape

from django.conf import settings


def render(title: str, body: str, cta_label: str = "", cta_path: str = "") -> tuple[str, str]:
    """Returns (html, text)."""
    base = settings.APP_BASE_URL.rstrip("/")
    url = f"{base}{cta_path}" if cta_path else ""
    button = ""
    if url and cta_label:
        button = (f'<p style="margin:24px 0"><a href="{escape(url, quote=True)}" '
                  'style="background:#0b6b3a;color:#fff;text-decoration:none;padding:12px 20px;'
                  f'border-radius:8px;font-weight:600;display:inline-block">{escape(cta_label)}</a></p>')
    html = (
        '<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">'
        '<div style="max-width:520px;margin:0 auto;padding:24px">'
        '<div style="font-size:20px;font-weight:700;color:#0b6b3a;margin-bottom:16px">theKapita</div>'
        '<div style="background:#fff;border-radius:12px;padding:24px;color:#1a1a1a">'
        f'<h2 style="margin:0 0 12px;font-size:18px">{escape(title)}</h2>'
        f'<p style="margin:0;line-height:1.5;font-size:15px">{escape(body)}</p>{button}</div>'
        '<p style="color:#888;font-size:12px;margin-top:16px">You get these because of your notification settings in the app '
        '(Profile &rarr; Notifications). We will never ask for your PIN or password by email.</p>'
        '</div></body></html>'
    )
    text = f"{title}\n\n{body}\n" + (f"\n{cta_label}: {url}\n" if url and cta_label else "") + "\n-- theKapita"
    return html, text


def render_code(title: str, intro: str, code: str, footnote: str) -> tuple[str, str]:
    """Email for a one-time code. Returns (html, text). Deliberately not sent through notify(): the code must not be
    stored in the notification inbox or pushed to devices."""
    html = (
        '<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">'
        '<div style="max-width:520px;margin:0 auto;padding:24px">'
        '<div style="font-size:20px;font-weight:700;color:#0b6b3a;margin-bottom:16px">theKapita</div>'
        '<div style="background:#fff;border-radius:12px;padding:24px;color:#1a1a1a">'
        f'<h2 style="margin:0 0 12px;font-size:18px">{escape(title)}</h2>'
        f'<p style="margin:0;line-height:1.5;font-size:15px">{escape(intro)}</p>'
        f'<p style="margin:24px 0;font-size:32px;font-weight:700;letter-spacing:8px;text-align:center">{escape(code)}</p>'
        f'<p style="margin:0;line-height:1.5;font-size:13px;color:#555">{escape(footnote)}</p></div>'
        '<p style="color:#888;font-size:12px;margin-top:16px">theKapita will never ask for your PIN or password by email.</p>'
        '</div></body></html>'
    )
    text = f"{title}\n\n{intro}\n\n    {code}\n\n{footnote}\n\n-- theKapita"
    return html, text


def render_rows(title: str, intro: str, rows: list[tuple[str, str]], footnote: str = "") -> tuple[str, str]:
    """Email with a short intro and a label/value table. Returns (html, text). Every value is escaped."""
    cells = "".join(
        f'<tr><td style="padding:6px 12px 6px 0;color:#666;font-size:13px;vertical-align:top;white-space:nowrap">{escape(k)}</td>'
        f'<td style="padding:6px 0;font-size:14px;font-weight:600">{escape(v)}</td></tr>'
        for k, v in rows if v
    )
    note = f'<p style="margin:16px 0 0;line-height:1.5;font-size:13px;color:#555">{escape(footnote)}</p>' if footnote else ""
    html = (
        '<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">'
        '<div style="max-width:520px;margin:0 auto;padding:24px">'
        '<div style="font-size:20px;font-weight:700;color:#0b6b3a;margin-bottom:16px">theKapita</div>'
        '<div style="background:#fff;border-radius:12px;padding:24px;color:#1a1a1a">'
        f'<h2 style="margin:0 0 12px;font-size:18px">{escape(title)}</h2>'
        f'<p style="margin:0 0 12px;line-height:1.5;font-size:15px">{escape(intro)}</p>'
        f'<table style="border-collapse:collapse">{cells}</table>{note}</div>'
        '<p style="color:#888;font-size:12px;margin-top:16px">We will never ask for your PIN or password by email.</p>'
        '</div></body></html>'
    )
    text = f"{title}\n\n{intro}\n\n" + "\n".join(f"{k}: {v}" for k, v in rows if v) + (f"\n\n{footnote}" if footnote else "") + "\n\n-- theKapita"
    return html, text
