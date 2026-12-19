import axios from 'axios';
import { Capacitor } from '@capacitor/core';

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1500;
const TIMEOUT_MS = 15000;
const LEGACY_RENDER_ORIGIN = /^https?:\/\/rent-house-3jm7\.onrender\.com(?=\/|$)/i;

export const PRODUCTION_API_URL = 'https://nhatrothanhtam.netlify.app/api';

/**
 * Dynamically resolves the API base URL based on runtime environment (Capacitor Native, PWA, or Web)
 */
export function getResolvedApiBaseUrl() {
  try {
    const customUrl = localStorage.getItem('custom_api_url')?.trim();
    if (customUrl && !LEGACY_RENDER_ORIGIN.test(customUrl)) {
      return customUrl.replace(/\/+$/, '');
    }
  } catch (e) {}

  const configuredUrl = import.meta.env.VITE_API_URL;
  const envUrl = LEGACY_RENDER_ORIGIN.test(configuredUrl || '') ? '' : configuredUrl;
  if (envUrl && envUrl.startsWith('http')) {
    return envUrl.replace(/\/+$/, '');
  }

  // Running as native Android/iOS app via Capacitor
  if (Capacitor.isNativePlatform() || (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform())) {
    return PRODUCTION_API_URL;
  }

  // Running in local dev or web proxy
  return (envUrl || '/api').replace(/\/+$/, '');
}

export const API_BASE_URL = getResolvedApiBaseUrl();

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  timeout: TIMEOUT_MS,
  headers: {
    'Content-Type': 'application/json'
  }
});

api.interceptors.request.use((config) => {
  // Ensure baseURL stays accurate if custom server is set
  config.baseURL = getResolvedApiBaseUrl();
  // Attach fallback session headers for cross-site cookie resilience (e.g. iOS Safari, Chrome incognito)
  try {
    const adminSession = localStorage.getItem('admin_session_id');
    const tenantSession = localStorage.getItem('tenant_session_id');
    if (adminSession) {
      config.headers['x-admin-session'] = adminSession;
    }
    if (tenantSession) {
      config.headers['x-tenant-session'] = tenantSession;
    }
  } catch (e) {}

  if (config.data instanceof FormData) {
    delete config.headers['Content-Type'];
    // FormData uploads may take longer
    config.timeout = 60000;
  }
  return config;
});

// Auto-retry logic for failed/timeout requests
api.interceptors.response.use(
  (response) => response.data,
  async (error) => {
    const config = error.config;

    // Don't retry if no config or already exhausted retries
    if (!config) {
      return Promise.reject(createCustomError(error));
    }

    // Initialize retry counter
    config.__retryCount = config.__retryCount || 0;

    // Determine if we should retry
    const isRetryable =
      !error.response || // Network error / timeout (no response at all)
      error.code === 'ECONNABORTED' || // Timeout
      error.code === 'ERR_NETWORK' || // Network error
      error.response?.status === 502 || // Bad Gateway
      error.response?.status === 503 || // Service Unavailable
      error.response?.status === 504 || // Gateway Timeout
      error.response?.status === 429;   // Too Many Requests

    // Only retry GET requests or explicitly marked safe requests
    const isSafeToRetry = config.method === 'get' || config.__forceRetry;

    if (isRetryable && isSafeToRetry && config.__retryCount < MAX_RETRIES) {
      config.__retryCount++;
      const delay = RETRY_DELAY_MS * config.__retryCount; // Exponential-ish backoff

      console.warn(
        `[API Retry] Attempt ${config.__retryCount}/${MAX_RETRIES} for ${config.method?.toUpperCase()} ${config.url} after ${delay}ms`
      );

      await new Promise(resolve => setTimeout(resolve, delay));
      return api.request(config);
    }

    return Promise.reject(createCustomError(error));
  }
);

function createCustomError(error) {
  const res = error.response?.data;
  let message;

  if (error.code === 'ECONNABORTED') {
    message = 'Yêu cầu bị hết thời gian chờ. Vui lòng kiểm tra kết nối mạng và thử lại.';
  } else if (!error.response) {
    message = 'Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng.';
  } else {
    message = res?.message || 'Có lỗi xảy ra trong quá trình xử lý. Vui lòng thử lại.';
  }

  const customError = new Error(message);
  customError.code = res?.code || error.code || 'NETWORK_ERROR';
  customError.status = error.response?.status;
  customError.details = res?.details || null;
  return customError;
}

/**
 * Helper to build absolute URL for media/images/meter photos when API is external
 */
export function getFullApiUrl(path = '') {
  if (!path) return '';
  // Older readings can contain an absolute meter-image URL from Render.
  const relativePath = path.replace(LEGACY_RENDER_ORIGIN, '');
  const mediaPath = relativePath.startsWith('/api/meter-images/') ? relativePath : path;
  if (/^(?:https?:)?\/\//i.test(mediaPath) || mediaPath.startsWith('blob:') || mediaPath.startsWith('data:')) {
    return mediaPath;
  }
  const cleanPath = mediaPath.startsWith('/') ? mediaPath : `/${mediaPath}`;
  const currentBase = getResolvedApiBaseUrl();
  if (currentBase.startsWith('http://') || currentBase.startsWith('https://')) {
    const backendOrigin = currentBase.replace(/\/api\/?$/, '');
    if (cleanPath.startsWith('/api/')) {
      return `${backendOrigin}${cleanPath}`;
    }
    if (cleanPath.startsWith('/uploads/')) {
      return `${backendOrigin}${cleanPath}`;
    }
    return `${currentBase}${cleanPath}`;
  }
  return cleanPath;
}

export default api;
