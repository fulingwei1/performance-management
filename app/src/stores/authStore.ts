import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Employee, LoginCredentials } from '@/types';
import { authApi } from '@/services/api';

interface AuthState {
  user: Employee | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  token: string | null;
  
  // Actions
  login: (credentials: LoginCredentials) => Promise<boolean>;
  logout: () => void;
  clearError: () => void;
  setToken: (token: string) => void;
  refreshCurrentUser: () => Promise<void>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      token: null,

      login: async (credentials: LoginCredentials) => {
        set({ isLoading: true, error: null });
        
        try {
          // 调用后端API登录
          const response = await authApi.login(
            credentials.username,
            credentials.idCardLast6
          );
          
          if (response.success) {
            const { user, token } = response.data;
            localStorage.setItem('token', token);
            set({ 
              user, 
              token,
              isAuthenticated: true, 
              isLoading: false,
              error: null
            });
            return true;
          } else {
            set({ 
              isLoading: false, 
              error: response.error || response.message || '登录失败'
            });
            return false;
          }
        } catch (error: any) {
          set({ 
            isLoading: false, 
            error: error.message || '网络错误，请稍后重试' 
          });
          return false;
        }
      },

      logout: () => {
        localStorage.removeItem('token');
        localStorage.removeItem('auth-storage');
        set({ 
          user: null, 
          token: null,
          isAuthenticated: false,
          error: null
        });
      },

      clearError: () => {
        set({ error: null });
      },
      
      setToken: (token: string) => {
        localStorage.setItem('token', token);
        set({ token });
      },

      refreshCurrentUser: async () => {
        // 记录发起请求时的 token。移动端网络较慢时，退出或切换账号
        // 可能发生在 /auth/me 返回之前；旧请求不能再覆盖新账号的状态。
        const requestToken = get().token;
        if (!requestToken || localStorage.getItem('token') !== requestToken) return;

        const isCurrentAuthRequest = () =>
          get().token === requestToken && localStorage.getItem('token') === requestToken;

        try {
          const response = await authApi.getCurrentUser();
          if (!isCurrentAuthRequest()) return;

          if (response.success) {
            set({ user: response.data, isAuthenticated: true, error: null });
            return;
          }
          localStorage.removeItem('token');
          localStorage.removeItem('auth-storage');
          set({ user: null, token: null, isAuthenticated: false, error: response.error || response.message || '登录已过期，请重新登录' });
        } catch (error: any) {
          if (!isCurrentAuthRequest()) return;

          localStorage.removeItem('token');
          localStorage.removeItem('auth-storage');
          set({
            user: null,
            token: null,
            isAuthenticated: false,
            error: error.message || '登录已过期，请重新登录'
          });
          throw error;
        }
      }
    }),
    {
      name: 'auth-storage',
      partialize: (state) => ({ 
        user: state.user, 
        isAuthenticated: state.isAuthenticated,
        token: state.token
      })
    }
  )
);
