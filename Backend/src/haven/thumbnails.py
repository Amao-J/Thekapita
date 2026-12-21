"""Small copies of listing photos, so lists don't download full-size originals (up to 8 MB each).

Made on the server right after an upload is confirmed (the original has already been verified by directory.uploads):
a 640px-wide JPEG with EXIF stripped and the camera's rotation applied. Best-effort: if anything fails the photo simply has
no thumbnail and clients fall back to the original, so an upload is never lost over this. `haven_thumbnails` backfills
photos uploaded before thumbnails existed."""
import io
import logging
import uuid

from PIL import Image, ImageOps

from directory import storage

log = logging.getLogger(__name__)

THUMB_MAX_SIDE = 640    # a full-width phone card is about 400 px wide at 1.5x
THUMB_QUALITY = 78
MAX_SOURCE_PIXELS = 60_000_000  # refuse decompression bombs: a small file can declare a gigantic canvas


def make_thumbnail(data: bytes):
    """JPEG bytes of the photo scaled to fit THUMB_MAX_SIDE, or None if it can't be read or is absurdly large."""
    try:
        img = Image.open(io.BytesIO(data))
        if img.width * img.height > MAX_SOURCE_PIXELS:
            return None
        img.draft("RGB", (THUMB_MAX_SIDE * 2, THUMB_MAX_SIDE * 2))  # JPEG only: decode at reduced size, much faster
        img = ImageOps.exif_transpose(img)
        has_alpha = img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info)
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGBA" if has_alpha else "RGB")
        img.thumbnail((THUMB_MAX_SIDE, THUMB_MAX_SIDE), Image.Resampling.LANCZOS)
        if img.mode == "RGBA":  # JPEG has no transparency: flatten onto white
            flat = Image.new("RGB", img.size, (255, 255, 255))
            flat.paste(img, mask=img.getchannel("A"))
            img = flat
        out = io.BytesIO()
        img.save(out, "JPEG", quality=THUMB_QUALITY, optimize=True, progressive=True)
        return out.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError):
        return None


def create_thumb(prefix: str, key: str) -> str:
    """Read the stored original, store its thumbnail under `{prefix}/thumbs/` and return that key. "" on any failure."""
    try:
        thumb = make_thumbnail(storage.get_object_bytes(key))
        if thumb is None:
            return ""
        thumb_key = f"{prefix}/thumbs/{uuid.uuid4().hex}.jpg"  # a different shape from uploads, so it can't be claimed as one
        storage.put_object(thumb_key, thumb, "image/jpeg")
        return thumb_key
    except Exception:  # noqa: BLE001 - best effort by design
        log.warning("Could not make a thumbnail for %s", key, exc_info=True)
        return ""
