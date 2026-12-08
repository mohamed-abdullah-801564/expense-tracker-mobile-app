// backend/api/feedback.js
// Serverless function to handle user feedback

import crypto from 'crypto';
import { Resend } from 'resend';

function timingSafeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

// In-memory rate limiting (best-effort per warm serverless instance)
const feedbackRateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_FEEDBACK_PER_HOUR = 5;

function isRateLimited(ip) {
  const now = Date.now();
  const timestamps = feedbackRateLimitMap.get(ip) || [];
  const recent = timestamps.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= MAX_FEEDBACK_PER_HOUR) {
    return true;
  }
  recent.push(now);
  feedbackRateLimitMap.set(ip, recent);
  if (feedbackRateLimitMap.size > 1000) {
    for (const [key, times] of feedbackRateLimitMap.entries()) {
      const valid = times.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
      if (valid.length === 0) feedbackRateLimitMap.delete(key);
      else feedbackRateLimitMap.set(key, valid);
    }
  }
  return false;
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Accept, Content-Type, X-Requested-With, x-app-secret'
  );
}

export default async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Enforce App Secret (fail closed when unconfigured)
  const expectedSecret = process.env.APP_SECRET;
  if (!expectedSecret) {
    console.error('APP_SECRET is not configured');
    return res.status(503).json({ error: 'Service authentication is not configured' });
  }

  const clientSecret = req.headers['x-app-secret'];
  if (!timingSafeCompare(clientSecret, expectedSecret)) {
    return res.status(401).json({ error: 'Unauthorized request' });
  }

  const clientIp =
    req.headers['x-real-ip'] ||
    req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
    req.socket?.remoteAddress ||
    'unknown';
  if (isRateLimited(clientIp)) {
    return res.status(429).json({ error: 'You have submitted feedback recently. Please wait before submitting again.' });
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.error('RESEND_API_KEY is not configured');
    return res.status(503).json({ error: 'Email service is not configured' });
  }

  try {
    const { rating, message, timestamp } = req.body || {};

    const numRating = Number(rating);
    if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
      return res.status(400).json({ error: 'Rating must be an integer between 1 and 5' });
    }

    const safeMessage = typeof message === 'string' ? message.slice(0, 5000) : '';
    const safeTimestamp = typeof timestamp === 'string' ? timestamp.slice(0, 100) : new Date().toISOString();
    const recipientEmail = process.env.FEEDBACK_TO_EMAIL || 'abdullah80905436780@gmail.com';

    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send({
      from: 'Expense Tracker <onboarding@resend.dev>',
      to: recipientEmail,
      subject: `App Feedback: ${numRating} Stars`,
      text: `User Rating: ${numRating}/5\nMessage: ${safeMessage || 'No suggestions'}\nReceived: ${safeTimestamp}`,
    });

    if (error) {
      console.error('Resend error:', error);
      return res.status(500).json({ error: 'Failed to send email' });
    }

    return res.status(200).json({
      success: true,
      message: 'Feedback sent successfully. Thank you!',
    });
  } catch (error) {
    console.error('Error processing feedback:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}

