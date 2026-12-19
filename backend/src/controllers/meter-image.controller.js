import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import * as meterImageRepo from '../repositories/meter-image.repo.js';
import * as readingRepo from '../repositories/reading.repo.js';
import { computeFileHash, METERS_DIR } from '../services/storage.service.js';
import { successResponse, errorResponse } from '../utils/response.util.js';

export const uploadMeterImage = async (req, res) => {
  let tempFilePath = null;
  try {
    const file = req.file || (req.files && req.files[0]);
    const { room_id, reading_type, reading_id, image_base64: bodyBase64, mime_type: bodyMimeType } = req.body || {};

    if (!file && !bodyBase64) {
      return errorResponse(res, 'Vui lòng chọn hoặc chụp ảnh đồng hồ.', 'BAD_REQUEST', 400);
    }

    if (!room_id) {
      return errorResponse(res, 'Vui lòng chọn phòng để tải ảnh đồng hồ.', 'BAD_REQUEST', 400);
    }

    const safeReadingType = reading_type === 'water' ? 'water' : 'electricity';
    let fileBuffer = null;
    let mimeType = bodyMimeType || 'image/jpeg';
    let storageKey = null;

    if (file) {
      tempFilePath = file.path || null;
      fileBuffer = tempFilePath && fs.existsSync(tempFilePath)
        ? fs.readFileSync(tempFilePath)
        : (file.buffer || null);
      mimeType = file.mimetype || mimeType;
      storageKey = tempFilePath ? path.basename(tempFilePath) : null;
    } else if (bodyBase64) {
      const dataUrlMatch = String(bodyBase64).match(/^data:([^;]+);base64,(.+)$/);
      if (dataUrlMatch) {
        mimeType = dataUrlMatch[1] || mimeType;
        fileBuffer = Buffer.from(dataUrlMatch[2], 'base64');
      } else {
        fileBuffer = Buffer.from(String(bodyBase64), 'base64');
      }
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      return errorResponse(res, 'Dữ liệu ảnh trống hoặc không hợp lệ. Vui lòng chụp/chọn lại ảnh.', 'BAD_REQUEST', 400);
    }

    const fileHash = (tempFilePath && computeFileHash(tempFilePath)) ||
      crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const imageBase64 = fileBuffer.toString('base64');
    const id = crypto.randomUUID();
    const imageUrl = `/api/meter-images/${id}/image`;
    if (!storageKey) {
      storageKey = `${id}.jpg`;
    }
    const sanitizedReadingId =
      reading_id && typeof reading_id === 'string' && reading_id.trim().length === 36
        ? reading_id.trim()
        : null;

    const meterImage = await meterImageRepo.create({
      id,
      room_id,
      reading_type: safeReadingType,
      reading_id: sanitizedReadingId,
      image_url: imageUrl,
      image_data: fileBuffer,
      image_base64: imageBase64,
      mime_type: mimeType,
      file_size: fileBuffer.length,
      storage_key: storageKey,
      image_hash: fileHash
    });

    // Automatically link to existing reading if reading_id is provided.
    // Do NOT duplicate raw BYTEA into readings table (image is already persisted in meter_images).
    if (sanitizedReadingId) {
      if (safeReadingType === 'electricity') {
        await readingRepo.attachElectricityReadingImage(sanitizedReadingId, {
          meter_image_id: id,
          image_url: imageUrl,
          image_data: null
        });
      } else {
        await readingRepo.attachWaterReadingImage(sanitizedReadingId, {
          meter_image_id: id,
          image_url: imageUrl,
          image_data: null
        });
      }
    }

    // Strip heavy binary/base64 fields from JSON response so Netlify Functions never exceed the 6MB response limit
    const { image_data: _rawBytes, image_base64: _rawB64, ...safeResponse } = meterImage || {};

    return successResponse(res, safeResponse, 'Tải ảnh đồng hồ lên thành công.', 201);
  } catch (err) {
    console.error('[Upload Meter Image Error]:', err);
    return errorResponse(res, 'Không thể tải ảnh đồng hồ: ' + (err.message || 'Lỗi máy chủ'), 'SERVER_ERROR', 500);
  } finally {
    if (tempFilePath && fs.existsSync(tempFilePath)) {
      try {
        fs.unlinkSync(tempFilePath);
      } catch {
        // Ignore cleanup errors on /tmp
      }
    }
  }
};

export const getMeterImageFile = async (req, res) => {
  try {
    const { id } = req.params;
    const record = await meterImageRepo.getImageDataById(id);
    if (!record) {
      return res.status(404).json({ error: 'Không tìm thấy ảnh đồng hồ.' });
    }

    const mimeType = record.mime_type || 'image/jpeg';

    // 1. If stored as binary BYTEA in Neon PostgreSQL
    if (record.image_data) {
      const buffer = Buffer.isBuffer(record.image_data) ? record.image_data : Buffer.from(record.image_data);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buffer);
    }

    // 2. If stored as Base64 in database
    if (record.image_base64) {
      const rawBase64 = record.image_base64.includes(',')
        ? record.image_base64.split(',')[1]
        : record.image_base64;
      const buffer = Buffer.from(rawBase64, 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buffer);
    }

    // 3. Fallback to local disk file if exists
    if (record.storage_key) {
      const localPath = path.join(METERS_DIR, record.storage_key);
      if (fs.existsSync(localPath)) {
        return res.sendFile(localPath);
      }
    }

    return res.status(404).json({ error: 'Không có dữ liệu ảnh.' });
  } catch (err) {
    console.error('[Get Meter Image File Error]:', err);
    return res.status(500).json({ error: 'Lỗi máy chủ khi tải ảnh.' });
  }
};
