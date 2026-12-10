require('dotenv').config();
const express = require('express');
const cors = require('cors');

const app = express();

// Middleware
app.use(cors()); // Allows requests from any frontend origin
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Environment Variables
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.OPTIMAPAY_API_KEY;
const API_SECRET = process.env.OPTIMAPAY_API_SECRET;
const ACCOUNT_ID = Number(process.env.OPTIMAPAY_ACCOUNT_ID) || 17;

const BASE_URL = 'https://optimapaybridge.co.ke/api/v2';

// Helper: Normalize Kenyan phone numbers to 2547XXXXXXXX / 2541XXXXXXXX
function formatKenyanPhone(phone) {
  if (!phone) return null;
  let cleaned = String(phone).replace(/\D/g, '');
  if (cleaned.startsWith('0') && cleaned.length === 10) {
    cleaned = '254' + cleaned.slice(1);
  } else if ((cleaned.startsWith('7') || cleaned.startsWith('1')) && cleaned.length === 9) {
    cleaned = '254' + cleaned;
  }
  return /^254[17]\d{8}$/.test(cleaned) ? cleaned : null;
}

// Helper: Safe fetch wrapper with timeout and JSON parsing
async function callOptimaPay(endpoint, payload) {
  if (!API_KEY || !API_SECRET) {
    return {
      ok: false,
      status: 500,
      data: { success: false, message: 'Server misconfiguration: Missing API credentials.' }
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000); // 20s timeout

  try {
    const response = await fetch(`${BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: {
        'X-API-Key': API_KEY,
        'X-API-Secret': API_SECRET,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeout);

    const rawText = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        status: 502,
        data: {
          success: false,
          message: 'Invalid non-JSON response received from OptimaPay.',
          raw: rawText.slice(0, 200)
        }
      };
    }

    return {
      ok: response.ok && parsed.success !== false,
      status: response.status,
      data: parsed
    };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout = err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      data: {
        success: false,
        message: isTimeout
          ? 'OptimaPay gateway timed out. Please try again.'
          : `Failed to reach OptimaPay gateway: ${err.message}`
      }
    };
  }
}

// Health check route (useful for Render)
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    service: 'OptimaPay STK Push Relay',
    endpoints: ['POST /pay', 'POST /status', 'GET /status/:checkout_request_id']
  });
});

// ==========================================
// 1. INITIATE STK PUSH: POST /pay
// ==========================================
app.post('/pay', async (req, res) => {
  try {
    const { phone, amount, reference, description, payment_account_id } = req.body;

    // Validate phone
    const formattedPhone = formatKenyanPhone(phone);
    if (!formattedPhone) {
      return res.status(400).json({
        success: false,
        message: 'Invalid phone number. Use format 2547XXXXXXXX, 07XXXXXXXX, or 01XXXXXXXX.'
      });
    }

    // Validate amount
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount < 1) {
      return res.status(400).json({
        success: false,
        message: 'Invalid amount. Minimum allowed amount is 1 KES.'
      });
    }

    const payload = {
      payment_account_id: Number(payment_account_id) || ACCOUNT_ID,
      phone: formattedPhone,
      amount: numericAmount,
      reference: reference || `ORD_${Date.now()}`,
      description: description || 'M-Pesa STK Push Payment'
    };

    const result = await callOptimaPay('/stkpush.php', payload);

    return res.status(result.ok ? 200 : result.status || 400).json({
      ...result.data,
      reference: payload.reference
    });
  } catch (error) {
    console.error('[/pay Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while processing payment request.'
    });
  }
});

// ==========================================
// 2. CHECK PAYMENT STATUS: POST /status
// ==========================================
app.post('/status', async (req, res) => {
  try {
    const checkoutRequestId = req.body.checkout_request_id || req.body.checkoutRequestId;

    if (!checkoutRequestId || typeof checkoutRequestId !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Missing required parameter: checkout_request_id'
      });
    }

    const result = await callOptimaPay('/status.php', {
      checkout_request_id: checkoutRequestId.trim()
    });

    return res.status(result.ok ? 200 : result.status || 400).json(result.data);
  } catch (error) {
    console.error('[/status Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while checking payment status.'
    });
  }
});

// Optional GET alias for easy browser/fetch status checks
app.get('/status/:checkout_request_id', async (req, res) => {
  try {
    const { checkout_request_id } = req.params;
    const result = await callOptimaPay('/status.php', {
      checkout_request_id: checkout_request_id.trim()
    });
    return res.status(result.ok ? 200 : result.status || 400).json(result.data);
  } catch (error) {
    console.error('[GET /status Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while checking payment status.'
    });
  }
});

// Handle malformed JSON bodies cleanly
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: 'Malformed JSON in request body.'
    });
  }
  next(err);
});

// 404 Catch-all
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.originalUrl} not found.`
  });
});

app.listen(PORT, () => {
  console.log(`OptimaPay server running on port ${PORT}`);
});
