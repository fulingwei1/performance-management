import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { MobileNav } from '../MobileNav';
import { useAuthStore } from '@/stores/authStore';

describe('MobileNav', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({
      user: {
        id: 'employee-1',
        name: '测试员工',
        department: '测试部门',
        subDepartment: '',
        role: 'employee',
        level: 'junior',
      },
      isAuthenticated: true,
      isLoading: false,
      error: null,
      token: 'token-1',
    });
    localStorage.setItem('token', 'token-1');
  });

  it('allows a mobile user to log out and clears the active token', () => {
    render(
      <MemoryRouter initialEntries={['/employee/dashboard']}>
        <MobileNav />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(localStorage.getItem('token')).toBeNull();
  });
});
