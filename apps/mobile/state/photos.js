/**
 * Picking and uploading listing photos (Haven). Same secure flow as the website (apps/web/src/ui/image.js):
 * the server issues a one-use signed upload, the file goes straight to private storage, then the server confirms it
 * and checks the bytes really are a JPEG/PNG/WebP before the photo joins the gallery.
 */
import * as ImagePicker from 'expo-image-picker';
import { ApiError } from '../api/client.js';

export const MAX_PHOTOS = 10; // keep in step with the server (haven.models.MAX_PHOTOS)
export const MAX_BYTES = 8 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function typeOf(asset) {
  const raw = (asset.mimeType || '').toLowerCase().replace('image/jpg', 'image/jpeg');
  if (EXT[raw]) return raw;
  const ext = (asset.uri.split('?')[0].split('.').pop() || '').toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] || '';
}

/** Opens the photo library. Returns [{ uri, type, name }] and the number skipped because of an unsupported type. */
export async function pickPhotos(limit) {
  if (limit <= 0) return { photos: [], skipped: 0 };
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    quality: 0.8, // re-encodes large camera photos to a smaller JPEG; also drops location metadata
    exif: false,
  });
  if (result.canceled) return { photos: [], skipped: 0 };
  const photos = [];
  let skipped = 0;
  result.assets.slice(0, limit).forEach((asset, i) => {
    const type = typeOf(asset);
    if (!type) { skipped += 1; return; }
    photos.push({ uri: asset.uri, type, name: `photo-${Date.now()}-${i}.${EXT[type]}`, size: asset.fileSize });
  });
  return { photos, skipped };
}

/** issue(spec) -> { key, upload_url, fields };  confirm(key) -> the saved photo. Throws ApiError with a readable message. */
export async function uploadPhoto(photo, { issue, confirm }) {
  let size = photo.size;
  if (!size) size = (await (await fetch(photo.uri)).blob()).size; // some pickers don't report a size
  if (size > MAX_BYTES) throw new ApiError(422, 'That photo is too large (8 MB maximum).');
  const { key, upload_url: uploadUrl, fields } = await issue({ filename: photo.name, content_type: photo.type, size });
  const form = new FormData();
  Object.entries(fields).forEach(([name, value]) => form.append(name, value));
  form.append('file', { uri: photo.uri, name: photo.name, type: photo.type }); // the file must be the LAST field
  let response;
  try {
    response = await fetch(uploadUrl, { method: 'POST', body: form });
  } catch {
    throw new ApiError(0, 'Could not reach photo storage. Check your connection.');
  }
  if (!response.ok) throw new ApiError(response.status, 'The photo could not be uploaded. Please try again.');
  return confirm(key);
}
