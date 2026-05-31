import axios from "axios";

const BASE_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:3001";

import { useAuthStore } from "../stores/authStore";

const api = axios.create({ baseURL: BASE_URL, withCredentials: true });

api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (res) => {
    if (res.data && typeof res.data.success === "boolean") {
      if (res.data.success) {
        return { ...res, data: res.data.data };
      } else {
        return Promise.reject(new Error(res.data.errors || "API Error"));
      }
    }
    return res;
  },
  (err) => {
    const msg = err.response?.data?.errors || err.message;
    return Promise.reject(new Error(msg));
  },
);

export default api;
