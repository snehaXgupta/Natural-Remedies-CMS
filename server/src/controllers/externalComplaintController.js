import path from 'node:path';
import logger from '../config/logger.js';
import { createComplaint } from '../services/complaintService.js';
import { storeSystemAttachments } from '../services/attachmentService.js';
import { Complaint, LookupValue } from '../models/index.js';

const VALID_SBUS = [
  'AHP - Rumicare',
  'AHP – Rumicare',
  'AHP-Rumicare',
];

/**
 * Detect MIME type and extension from buffer magic bytes to ensure
 * attachments pass system validation.
 */
function detectMimeAndExt(buffer, headerMime = '') {
  // 1. JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimetype: 'image/jpeg', ext: '.jpg' };
  }
  // 2. PNG: 89 50 4E 47
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimetype: 'image/png', ext: '.png' };
  }
  // 3. WebP: RIFF .... WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mimetype: 'image/webp', ext: '.webp' };
  }
  // 4. PDF: %PDF (25 50 44 46)
  if (buffer.length >= 4 && buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    return { mimetype: 'application/pdf', ext: '.pdf' };
  }
  // Content-Type header fallbacks
  const cleanHeader = (headerMime || '').split(';')[0].trim().toLowerCase();
  if (cleanHeader === 'image/jpeg' || cleanHeader === 'image/jpg') {
    return { mimetype: 'image/jpeg', ext: '.jpg' };
  }
  if (cleanHeader === 'image/png') {
    return { mimetype: 'image/png', ext: '.png' };
  }
  if (cleanHeader === 'image/webp') {
    return { mimetype: 'image/webp', ext: '.webp' };
  }
  if (cleanHeader === 'application/pdf') {
    return { mimetype: 'application/pdf', ext: '.pdf' };
  }
  // Default fallback to JPEG
  return { mimetype: 'image/jpeg', ext: '.jpg' };
}

/**
 * Convert a hex-encoded string (optional `0x` / `hex:` prefix or whitespace) into a Buffer.
 * Returns null if the input is not valid even-length hexadecimal data.
 */
export function hexToBuffer(raw) {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().replace(/^(?:0x|hex:)/i, '').replace(/\s+/g, '');
  if (!cleaned || cleaned.length < 8 || cleaned.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) return null;
  const buf = Buffer.from(cleaned, 'hex');
  return buf.length > 0 ? buf : null;
}

function looksLikeNewMediaToken(str) {
  if (!str) return false;
  if (/^(?:https?:\/\/|data:[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+|0x|hex:)/i.test(str)) return true;
  if (hexToBuffer(str)) return true;
  if (str.length > 50 && /^[A-Za-z0-9+/=\r\n]+$/.test(str)) return true;
  return false;
}

/**
 * Split a comma-separated string of multiple media items without breaking
 * `data:<mime>;base64,<payload>` headers or URL query parameters with commas.
 */
export function splitMediaItems(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];

  // Handle JSON-stringified arrays or objects sent inside string fields (e.g. '["https://...","https://..."]')
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.flatMap((el) => (typeof el === 'string' ? splitMediaItems(el) : el ? [el] : []));
      }
      if (parsed && typeof parsed === 'object') return [parsed];
    } catch {
      // Fall through to comma splitting
    }
  }

  if (!trimmed.includes(',')) return [trimmed];

  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  const items = [];
  for (let i = 0; i < parts.length; i++) {
    let cur = parts[i];
    // Re-join `data:<mime>;base64,<payload>` or `data:<mime>;hex,<payload>` split at its own header comma
    if (/^data:[^,]*;(?:base64|hex)$/i.test(cur) && i + 1 < parts.length) {
      cur = `${cur},${parts[++i]}`;
    } else if (/^https?:\/\//i.test(cur)) {
      // Preserve commas inside a single URL unless the next chunk starts a distinct media token
      while (i + 1 < parts.length && !looksLikeNewMediaToken(parts[i + 1])) {
        cur = `${cur},${parts[++i]}`;
      }
    }
    items.push(cur);
  }
  return items;
}

/**
 * Downloads or decodes incoming WhatsApp media and stores it as a permanent
 * attachment on the complaint via storeSystemAttachments.
 */
async function processIncomingMedia(complaint, data) {
  const candidates = [];
  for (const [k, v] of Object.entries(data || {})) {
    if (!v) continue;
    if (/^(whatsapp_?media|media|attachment|file|image|base64|hex)/i.test(k)) {
      candidates.push(v);
    }
  }

  const rawList = [];
  for (const item of candidates) {
    if (!item) continue;
    if (Array.isArray(item)) {
      for (const el of item) {
        if (typeof el === 'string') rawList.push(...splitMediaItems(el));
        else if (el) rawList.push(el);
      }
    } else if (typeof item === 'string') {
      rawList.push(...splitMediaItems(item));
    } else if (typeof item === 'object') {
      rawList.push(item);
    }
  }

  if (rawList.length === 0) {
    logger.info({ complaintNumber: complaint.complaintNumber, payloadKeys: Object.keys(data || {}) }, 'No incoming WhatsApp media items detected in payload');
    return { stored: 0, rejected: [] };
  }

  const files = [];
  let index = 1;

  for (const item of rawList) {
    try {
      let buffer = null;
      let headerMime = null;
      let originalName = `whatsapp_attachment_${index}`;
      let sourceFormat = null;
      let sourceUrl = null;

      if (typeof item === 'string') {
        if (/^https?:\/\//i.test(item)) {
          // Download directly from public or presigned URL
          sourceFormat = 'url';
          sourceUrl = item;
          const res = await fetch(item, {
            signal: AbortSignal.timeout(20_000),
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
            },
          });
          if (res.ok) {
            headerMime = res.headers.get('content-type');
            buffer = Buffer.from(await res.arrayBuffer());
            try {
              const urlPath = new URL(item).pathname;
              const base = path.basename(urlPath);
              if (base && base.includes('.')) originalName = base;
            } catch {}
          } else {
            logger.warn({ status: res.status, url: item, complaintNumber: complaint.complaintNumber }, 'Could not download WhatsApp media URL');
          }
        } else if (item.startsWith('data:')) {
          const hexMatch = item.match(/^data:([a-zA-Z0-9\/+.-]+);hex,(.+)$/s);
          if (hexMatch) {
            sourceFormat = 'hex';
            headerMime = hexMatch[1];
            buffer = hexToBuffer(hexMatch[2]);
          } else {
            // Data URI base64
            sourceFormat = 'base64';
            const matches = item.match(/^data:([a-zA-Z0-9\/+.-]+);base64,(.+)$/s);
            if (matches) {
              headerMime = matches[1];
              buffer = Buffer.from(matches[2], 'base64');
            } else {
              const comma = item.indexOf(',');
              if (comma !== -1) {
                buffer = Buffer.from(item.slice(comma + 1), 'base64');
              }
            }
          }
        } else {
          // Check hex before generic base64 (hex chars are a subset of base64 chars)
          const hexBuf = hexToBuffer(item);
          if (hexBuf) {
            sourceFormat = 'hex';
            buffer = hexBuf;
          } else if (item.length > 50 && /^[A-Za-z0-9+/=\r\n]+$/.test(item.slice(0, 100))) {
            sourceFormat = 'base64';
            buffer = Buffer.from(item, 'base64');
          }
        }
      } else if (typeof item === 'object' && item !== null) {
        const url = item.url || item.link || item.mediaUrl;
        const hexVal = item.hex || item.hexData || (String(item.encoding || item.format || '').toLowerCase() === 'hex' ? (item.data || item.content) : null);
        const b64 = item.base64 || item.data || item.content;
        headerMime = item.mime || item.mimetype || item.contentType || null;
        if (url && /^https?:\/\//i.test(url)) {
          sourceFormat = 'url';
          sourceUrl = url;
          const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
          if (res.ok) {
            headerMime = res.headers.get('content-type') || headerMime;
            buffer = Buffer.from(await res.arrayBuffer());
          } else {
            logger.warn({ status: res.status, url, complaintNumber: complaint.complaintNumber }, 'Could not download WhatsApp media object URL');
          }
        } else if (hexVal) {
          sourceFormat = 'hex';
          buffer = hexToBuffer(String(hexVal));
        } else if (b64) {
          const b64Str = typeof b64 === 'string' ? b64 : '';
          const hexBuf = !b64Str.startsWith('data:') ? hexToBuffer(b64Str) : null;
          if (hexBuf) {
            sourceFormat = 'hex';
            buffer = hexBuf;
          } else {
            sourceFormat = 'base64';
            const cleanB64 = b64Str.replace(/^data:[^;]+;base64,/, '');
            buffer = Buffer.from(cleanB64, 'base64');
          }
        }
        if (item.name || item.filename || item.originalName) {
          originalName = item.name || item.filename || item.originalName;
        }
      }

      if (!buffer || buffer.length === 0) continue;

      const detected = detectMimeAndExt(buffer, headerMime);
      const validExtsForMime = {
        'image/jpeg': ['.jpg', '.jpeg'],
        'image/png': ['.png'],
        'image/webp': ['.webp'],
        'application/pdf': ['.pdf'],
      }[detected.mimetype];
      const ext = path.extname(originalName).toLowerCase();
      if (!ext) {
        originalName = `${originalName}${detected.ext}`;
      } else if (validExtsForMime && !validExtsForMime.includes(ext)) {
        originalName = `${originalName.slice(0, -ext.length)}${detected.ext}`;
      } else if (!['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.docx', '.xlsx'].includes(ext)) {
        originalName = `${originalName}${detected.ext}`;
      }

      logger.info(
        {
          complaintId: complaint._id,
          complaintNumber: complaint.complaintNumber,
          sourceFormat: sourceFormat || 'file',
          sourceUrl: sourceUrl || undefined,
          originalName,
          mimetype: detected.mimetype,
          sizeBytes: buffer.length,
        },
        'Processed incoming WhatsApp media item',
      );

      files.push({
        originalname: originalName,
        mimetype: detected.mimetype,
        buffer,
        size: buffer.length,
        sourceFormat: sourceFormat || 'file',
        sourceUrl,
      });
      index++;
    } catch (itemErr) {
      logger.warn({ err: itemErr, complaintNumber: complaint.complaintNumber }, 'Failed to parse individual WhatsApp media item');
    }
  }

  if (files.length > 0) {
    return await storeSystemAttachments(complaint, files, 'whatsapp');
  }
  return { stored: 0, rejected: [] };
}

/**
 * Capture complaint webhook designed to replace the Salesforce Apex REST endpoint:
 * POST /externalsource1/services/apexrest/api/complaintCapture/Complaint_Management__c
 *
 * Invoked directly from the WhatsApp integration layer (e.g. Fingertip Plus / Meta bot)
 * without requiring authentication headers.
 */
export async function captureComplaintWebhook(req, res) {
  try {
    const data = Array.isArray(req.body) ? req.body[0] : req.body;
    if (!data || typeof data !== 'object') {
      return res.status(400).json([
        {
          status: 'Failed',
          salesforceId: null,
          objectName: 'Complaint_Management__c',
          jsonDataDebug: null,
          hasError: true,
          ExternalId: null,
          errorMessage: 'Invalid request payload: expected a JSON object.',
        },
      ]);
    }

    // Support both vendor spelling "rasied..." and standard "raised..."
    const email = (data.raisedByEmail || data.rasiedByEmail || '').trim();
    const number = (data.raisedByNumber || data.rasiedByNumber || '').trim();
    const rawName = (data.raisedByName || data.rasiedByName || '').trim();
    const name = rawName || (email ? email.split('@')[0] : 'WhatsApp Customer');

    const customerType = (data.customerType || '').trim();
    const reporterType = ['Customer', 'Retailer', 'Distributor'].includes(customerType) ? customerType : 'Customer';

    const sbu = (data.SBU || data.sbu || '').trim();
    const country = (data.country || 'India').trim();
    const headQuarter = (data.complaintHeadQuarter || data.headQuarter || (country === 'India' ? 'India' : country)).trim();
    const origin = (data.origin || 'WhatsApp').trim();
    const shortDesc = (data.shortDescription || '').trim();
    const retailer = (data.customerName || data.distributedRetailerName || data.distributorRetailerName || '').trim();
    const productName = (data.productName || '').trim();
    const batchNumber = (data.batchNumber || '').trim();

    // 1. SBU Validation (accept normalized Rumicare variants + active DB lookup values)
    const normalizeSbu = (v) => String(v || '').replace(/[–—-]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
    const sbuNorm = normalizeSbu(sbu);
    const activeSbus = await LookupValue.find({ list: 'sbu', active: true }, { value: 1 }).lean();
    const isValidSbu =
      Boolean(sbu) && (
        VALID_SBUS.some((v) => normalizeSbu(v) === sbuNorm) ||
        activeSbus.some((v) => normalizeSbu(v.value) === sbuNorm)
      );
    if (!isValidSbu) {
      return res.status(400).json([
        {
          status: 'Failed',
          salesforceId: null,
          objectName: 'Complaint_Management__c',
          jsonDataDebug: null,
          hasError: true,
          ExternalId: null,
          errorMessage: `Invalid SBU ${sbu || 'null'} value. Valid values are: {${VALID_SBUS.join(', ')}}`,
        },
      ]);
    }

    // 2. Required fields validation
    if (!shortDesc) {
      return res.status(400).json([
        {
          status: 'Failed',
          salesforceId: null,
          objectName: 'Complaint_Management__c',
          jsonDataDebug: null,
          hasError: true,
          ExternalId: null,
          errorMessage: 'Missing required field: shortDescription.',
        },
      ]);
    }

    if (!retailer) {
      return res.status(400).json([
        {
          status: 'Failed',
          salesforceId: null,
          objectName: 'Complaint_Management__c',
          jsonDataDebug: null,
          hasError: true,
          ExternalId: null,
          errorMessage: 'Missing required field: customerName or distributedRetailerName.',
        },
      ]);
    }

    if (!productName) {
      return res.status(400).json([
        {
          status: 'Failed',
          salesforceId: null,
          objectName: 'Complaint_Management__c',
          jsonDataDebug: null,
          hasError: true,
          ExternalId: null,
          errorMessage: 'Missing required field: productName.',
        },
      ]);
    }

    // Build the complaint payload for createComplaint
    const complaintInput = {
      complaintDate: new Date(),
      origin,
      requester: {
        name: name.slice(0, 100),
        email: email.slice(0, 200) || 'whatsapp@naturalremedies.com',
        mobile: number.slice(0, 20) || 'N/A',
        type: reporterType,
      },
      sbu,
      country,
      headQuarter,
      shortDescription: shortDesc.slice(0, 500),
      customer: {
        name: retailer.slice(0, 200),
      },
      reportedProduct: {
        name: productName.slice(0, 200),
        batchNumber: batchNumber.slice(0, 60),
      },
    };

    const context = {
      ip: req.ip,
      userAgent: req.get('user-agent') || 'WhatsApp-Integration',
      source: 'WhatsApp Webhook',
    };

    const created = await createComplaint(complaintInput, {
      actor: null,
      origin: 'WhatsApp',
      context,
    });

    logger.info(
      { complaintId: created._id, complaintNumber: created.complaintNumber, sbu, origin },
      'Complaint created via WhatsApp webhook (Salesforce replacement)'
    );

    // Download/decode & attach media if present
    try {
      const mediaResult = await processIncomingMedia(created, data);
      if (mediaResult.stored > 0) {
        logger.info(
          { complaintId: created._id, complaintNumber: created.complaintNumber, storedCount: mediaResult.stored, rejected: mediaResult.rejected },
          'Successfully attached WhatsApp media to complaint'
        );
      } else if (mediaResult.rejected?.length) {
        logger.warn(
          { complaintId: created._id, complaintNumber: created.complaintNumber, rejected: mediaResult.rejected },
          'WhatsApp media items were rejected during validation'
        );
      }
    } catch (mediaErr) {
      logger.error({ err: mediaErr, complaintId: created._id }, 'Error attaching WhatsApp media');
    }

    const debugString = `Rasied By Name >> ${rawName || null}, Rasied By Email >> ${email || null}, Rasied By Number >> ${number || null}, SUBU >> ${sbu}, Origin >> ${origin}, Short Description >> ${shortDesc}, Distributed Retailer Name >> ${retailer}, Product Name >> ${productName}, Batch Number >> ${batchNumber || null}, Complaint Head Quarter >> ${headQuarter}, Country >> ${country}, ObjectName >> Complaint_Management__c`;

    return res.status(200).json([
      {
        status: 'Data Captured Successfully!',
        salesforceId: created._id.toString(),
        complaintNumber: created.complaintNumber,
        objectName: 'Complaint_Management__c',
        jsonDataDebug: debugString,
        hasError: false,
        ExternalId: created.complaintNumber,
        errorMessage: null,
      },
    ]);
  } catch (err) {
    logger.error({ err }, 'Error processing WhatsApp complaint webhook');
    return res.status(500).json([
      {
        status: 'Failed',
        salesforceId: null,
        objectName: 'Complaint_Management__c',
        jsonDataDebug: null,
        hasError: true,
        ExternalId: null,
        errorMessage: err.message || 'Internal server error while capturing complaint.',
      },
    ]);
  }
}

/**
 * Standalone media sync webhook to support vendor middleware syncing media after complaint capture
 * POST /api/media-sync
 */
export async function syncMediaWebhook(req, res) {
  try {
    const data = Array.isArray(req.body) ? req.body[0] : req.body;
    if (!data || typeof data !== 'object') {
      return res.status(400).json({ success: false, errorMessage: 'Invalid request payload' });
    }

    const complaintRef = data.complaintNumber || data.ExternalId || data.salesforceId || data.complaintId || data.id;
    let complaint = null;

    if (complaintRef) {
      if (/^[0-9a-fA-F]{24}$/.test(complaintRef)) {
        complaint = await Complaint.findById(complaintRef);
      } else {
        complaint = await Complaint.findOne({ complaintNumber: complaintRef });
      }
    }

    // Fallback: If no ref provided or not found, find the most recent WhatsApp complaint created in the last 15 minutes
    if (!complaint) {
      const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
      complaint = await Complaint.findOne({ origin: 'WhatsApp', createdAt: { $gte: fifteenMinutesAgo } }).sort({ createdAt: -1 });
    }

    if (!complaint) {
      return res.status(404).json({ success: false, errorMessage: 'Complaint not found to attach media' });
    }

    const result = await processIncomingMedia(complaint, data);
    return res.status(200).json({
      success: true,
      status: 'Media Synced Successfully',
      complaintNumber: complaint.complaintNumber,
      stored: result.stored,
      rejected: result.rejected,
    });
  } catch (err) {
    logger.error({ err }, 'Error in syncMediaWebhook');
    return res.status(500).json({ success: false, errorMessage: err.message });
  }
}
