const express = require('express');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Persistent JSON Database Configuration
const TOKENS_FILE = path.join(__dirname, 'tokens.json');

// Helper to load tokens from the JSON database file
function loadTokens() {
  try {
    if (!fs.existsSync(TOKENS_FILE)) {
      // Create empty database file if it doesn't exist
      fs.writeFileSync(TOKENS_FILE, JSON.stringify([], null, 2));
      return new Set();
    }
    const rawData = fs.readFileSync(TOKENS_FILE, 'utf8');
    const parsedData = JSON.parse(rawData);
    return new Set(Array.isArray(parsedData) ? parsedData : []);
  } catch (error) {
    console.error(`[Database] Error reading database file "${TOKENS_FILE}":`, error.message);
    return new Set();
  }
}

// Helper to save tokens to the JSON database file
function saveTokens(tokenSet) {
  try {
    const tokenArray = Array.from(tokenSet);
    fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokenArray, null, 2));
  } catch (error) {
    console.error(`[Database] Error writing to database file "${TOKENS_FILE}":`, error.message);
  }
}

// Active Scheduler State
let currentIntervalSeconds = 300; // Default 5 minutes (300 seconds)
let schedulerTimer = null;

// Helper function to dispatch a push notification to a single token
async function sendPushNotification(token) {
  if (!token || token.includes('REPLACE_WITH_YOUR_EXPO_PUSH_TOKEN') || token.includes('SIMULATOR')) {
    console.warn(`[${new Date().toISOString()}] Warning: Skipping push for invalid or mock token: "${token}"`);
    return { success: false, reason: 'invalid_token' };
  }

  // Generate random amount between 2000 INR and 10000 INR
  const randomAmount = Math.floor(Math.random() * (10000 - 2000 + 1)) + 2000;

  const payload = {
    to: token,
    title: "Rays of Hope - Shikshan Ej Kalyan Sankul",
    body: `Tap here to donate ₹${randomAmount.toLocaleString('en-IN')} to the trust and support today's cause.`,
    data: {
      action: "TRIGGER_PAYMENT",
      amount: randomAmount,
      path: "/campaign1"
    },
    sound: "default"
  };

  try {
    console.log(`[${new Date().toISOString()}] Sending push notification to token: ${token}`);
    const response = await axios.post('https://exp.host/--/api/v2/push/send', payload, {
      headers: {
        'Accept': 'application/json',
        'Accept-encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      }
    });

    const data = response.data;
    // Check if the individual token is inactive or unregistered
    if (data && data.data && data.data.status === 'error') {
      const errorMsg = data.data.message || '';
      if (errorMsg.includes('DeviceNotRegistered') || data.data.details?.error === 'DeviceNotRegistered') {
        console.log(`[Registry] Removing stale/unregistered token: ${token}`);
        const tokenSet = loadTokens();
        if (tokenSet.delete(token)) {
          saveTokens(tokenSet);
        }
      }
    }
    
    return { success: true, response: data };
  } catch (error) {
    console.error(`[Expo Gateway] Error sending to ${token}:`, error.message);
    
    // Auto-clean if Expo returns a 400 with invalid token errors
    if (error.response && error.response.status === 400) {
      console.log(`[Registry] Cleaning up failed token due to API rejection: ${token}`);
      const tokenSet = loadTokens();
      if (tokenSet.delete(token)) {
        saveTokens(tokenSet);
      }
    }
    
    return { success: false, error: error.message };
  }
}

// Helper to push to all registered tokens in the JSON database
async function pushToAllRegisteredTokens() {
  const tokenSet = loadTokens();
  const tokens = Array.from(tokenSet);
  if (tokens.length === 0) {
    console.log(`[${new Date().toISOString()}] Push scheduler tick: No devices registered in database. Skipping.`);
    return { dispatched: 0 };
  }

  console.log(`[${new Date().toISOString()}] Broad-dispatching pushes to all ${tokens.length} registered devices...`);
  const promises = tokens.map(token => sendPushNotification(token));
  const results = await Promise.all(promises);
  
  const successes = results.filter(r => r.success).length;
  console.log(`[${new Date().toISOString()}] Scheduler dispatch complete. Success: ${successes}/${tokens.length}`);
  return { dispatched: tokens.length, successes };
}

// Dynamic Scheduler Core
function startScheduler() {
  // Clear any existing active schedule timer
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }

  console.log(`[Scheduler] Activated. Recurrence: every ${currentIntervalSeconds} seconds.`);
  
  schedulerTimer = setInterval(async () => {
    console.log(`[Scheduler] Tick: Running scheduled push routine...`);
    await pushToAllRegisteredTokens();
  }, currentIntervalSeconds * 1000);
}

// 1. POST /register-token - Invoked by mobile clients on startup
app.post('/register-token', (req, res) => {
  const { token } = req.body;

  if (!token) {
    return res.status(400).json({ error: "Missing 'token' in request body." });
  }

  if (token.includes('SIMULATOR') || token.includes('FALLBACK')) {
    console.log(`[Registry] Ignored mock/development fallback token: ${token}`);
    const tokenSet = loadTokens();
    return res.status(200).json({
      message: "Mock token received and ignored (safely skipped registry).",
      totalRegistered: tokenSet.size
    });
  }

  const tokenSet = loadTokens();
  const isNew = !tokenSet.has(token);
  
  if (isNew) {
    tokenSet.add(token);
    saveTokens(tokenSet);
    console.log(`[Registry] New device registered successfully in JSON database! Token: ${token}`);
    console.log(`[Registry] Total active devices in database: ${tokenSet.size}`);
  } else {
    console.log(`[Registry] Refreshed registration for existing token: ${token}`);
  }

  return res.status(200).json({
    message: isNew ? "Registration successful!" : "Device token already registered, registration refreshed.",
    token,
    totalRegistered: tokenSet.size
  });
});

// 2. GET /set-time/:seconds - Resets the push interval dynamically at runtime
app.get('/set-time/:seconds', (req, res) => {
  const seconds = parseInt(req.params.seconds, 10);

  if (isNaN(seconds) || seconds <= 0) {
    return res.status(400).json({
      error: "Invalid interval. Please provide a positive integer representing seconds."
    });
  }

  currentIntervalSeconds = seconds;
  console.log(`[Rescheduler] Request received. Resetting push timer to ${seconds} seconds...`);
  
  // Re-initialize scheduler with new interval
  startScheduler();

  const tokenSet = loadTokens();
  return res.status(200).json({
    message: `Push interval dynamically updated to ${seconds} seconds successfully!`,
    currentIntervalSeconds,
    totalRegistered: tokenSet.size
  });
});

// 3. GET /health - Render.com uptime monitoring and diagnostic dashboard
app.get('/health', (req, res) => {
  const tokenSet = loadTokens();
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    registeredDevicesCount: tokenSet.size,
    schedulerIntervalSeconds: currentIntervalSeconds,
    activeSubscribers: Array.from(tokenSet)
  });
});

// 4. POST /simulate-push - Manual on-demand simulation targeting all registered devices
app.post('/simulate-push', async (req, res) => {
  const result = await pushToAllRegisteredTokens();
  return res.status(200).json({
    message: "Simulation broad-dispatch triggered!",
    summary: result
  });
});

// Start Express Server and Boot Scheduler
app.listen(PORT, () => {
  console.log(`==================================================`);
  console.log(`   PERSISTENT JSON MULTI-USER BACKEND RUNNING     `);
  console.log(`==================================================`);
  console.log(`Server listening on port: ${PORT}`);
  console.log(`Database Location: ${TOKENS_FILE}`);
  console.log(`Health Diagnostic: http://localhost:${PORT}/health`);
  console.log(`Auto-Registration: http://localhost:${PORT}/register-token`);
  console.log(`Dynamic Reschedule: http://localhost:${PORT}/set-time/[seconds]`);
  console.log(`Manual Simulation: http://localhost:${PORT}/simulate-push`);
  console.log(`--------------------------------------------------`);
  
  // Create / verify initial database status
  const tokenSet = loadTokens();
  console.log(`[Database] Loaded ${tokenSet.size} active tokens from tokens.json.`);
  
  // Start the initial scheduler loop (Default: 5 minutes)
  startScheduler();
  console.log(`==================================================`);
});
