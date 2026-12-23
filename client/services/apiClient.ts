import axios from 'axios';
import { clearRejectedBrowserSession } from '@/lib/sessionAuth';


const apiClient = axios.create({
    baseURL: "/api",
    timeout: 300000, // 5 minutes — AI processing (parsing, embedding) can be slow
    headers:{
        'Content-Type':'application/json',
    },
});

apiClient.interceptors.request.use(
    (config)=>{

        if (typeof window !== 'undefined') {
            const token = localStorage.getItem('token');
            if (token) {
                config.headers.Authorization = `Bearer ${token}`;
            }
        }
        return config;
    },
    (error)=>{
        return Promise.reject(error);
    }
);

apiClient.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error?.response?.status === 401) {
            const authorization = error.config?.headers?.Authorization;
            if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
                clearRejectedBrowserSession(authorization.slice(7));
            }
        }
        return Promise.reject(error);
    }
);

export default apiClient;