import axios from "axios";

export const axiosInstance = axios.create({
  baseURL: import.meta.env?.MODE === "development" ? "http://localhost:5001/api" : "/api",
  withCredentials: true,
});

let authTokenGetter = null;

export const setAuthTokenGetter = (getter) => {
  authTokenGetter = getter;
};

axiosInstance.interceptors.request.use(async (config) => {
  if (authTokenGetter) {
    try {
      const token = await authTokenGetter();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    } catch (err) {
      console.error("Failed to retrieve Clerk token for Axios request:", err);
    }
  }
  return config;
});
