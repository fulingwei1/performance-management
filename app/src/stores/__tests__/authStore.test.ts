import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '@/services/api';
import { useAuthStore } from '../authStore';

vi.mock('@/services/api', () => ({
  authApi: {
    login: vi.fn(),
    getCurrentUser: vi.fn(),
  },
}));

const oldUser = {
  id: 'employee-old',
  name: '旧账号',
  department: '测试部门',
  subDepartment: '',
  role: 'employee' as const,
  level: 'junior' as const,
};

const newUser = {
  ...oldUser,
  id: 'employee-new',
  name: '新账号',
};

describe('authStore refreshCurrentUser', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    useAuthStore.setState({
      user: oldUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      token: 'old-token',
    });
    localStorage.setItem('token', 'old-token');
  });

  it('does not restore an old user after logout and account switching', async () => {
    let resolveRequest: (value: { success: boolean; data: typeof oldUser }) => void;
    vi.mocked(authApi.getCurrentUser).mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );

    const refreshPromise = useAuthStore.getState().refreshCurrentUser();

    useAuthStore.getState().logout();
    localStorage.setItem('token', 'new-token');
    useAuthStore.setState({ user: newUser, isAuthenticated: true, token: 'new-token' });

    resolveRequest!({ success: true, data: oldUser });
    await refreshPromise;

    expect(useAuthStore.getState().user).toEqual(newUser);
    expect(useAuthStore.getState().token).toBe('new-token');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });
});
