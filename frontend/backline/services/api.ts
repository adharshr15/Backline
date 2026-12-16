import axios from 'axios';

export const BASE_URL = "http://10.246.73.207:3000"

const api = axios.create({
  baseURL: BASE_URL
})

export const setAuthToken = (token: string) => {
  api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
};

export default api;