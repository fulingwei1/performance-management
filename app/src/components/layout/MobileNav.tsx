import React, { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Bars3Icon,
  BoltIcon,
  ChartBarIcon,
  ChatBubbleLeftRightIcon,
  ClipboardDocumentListIcon,
  Cog6ToothIcon,
  HomeIcon,
  StarIcon,
  Squares2X2Icon,
  WalletIcon,
  UserGroupIcon,
  DocumentCheckIcon,
  ExclamationTriangleIcon,
  ArrowRightOnRectangleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { useAuthStore } from '../../stores/authStore';
import { getLevelLabel } from '@/lib/config';

type UserRole = 'employee' | 'manager' | 'gm' | 'hr' | 'admin';

interface NavItem {
  name: string;
  path: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
}

const roleNavItems: Record<UserRole, NavItem[]> = {
  employee: [
    { name: '工作台', path: '/employee/dashboard', icon: HomeIcon },
    { name: '工资条', path: '/employee/payroll', icon: WalletIcon },
  ],
  manager: [
    { name: '工作台', path: '/manager/dashboard', icon: HomeIcon },
    { name: '工资异议', path: '/manager/payroll-disputes', icon: ExclamationTriangleIcon },
    { name: '考核模板', path: '/manager/assessment-templates', icon: Cog6ToothIcon },
  ],
  gm: [
    { name: '数据分析', path: '/gm/analytics', icon: ChartBarIcon },
    { name: '工资异议', path: '/gm/payroll-disputes', icon: ExclamationTriangleIcon },
  ],
  hr: [
    { name: '管理员工作台', path: '/hr/dashboard', icon: HomeIcon },
    { name: '考评工作台', path: '/manager/dashboard', icon: UserGroupIcon },
    { name: '数据分析', path: '/hr/analytics', icon: ChartBarIcon },
    { name: '数据管理', path: '/hr/data-io', icon: Squares2X2Icon },
    { name: '考核配置', path: '/hr/assessment-config', icon: Cog6ToothIcon },
    { name: '每月之星', path: '/hr/monthly-stars', icon: StarIcon },
    { name: '工资核对', path: '/hr/payroll-review', icon: DocumentCheckIcon },
    { name: '工资异议', path: '/hr/payroll-disputes', icon: ExclamationTriangleIcon },
    { name: '满意度统计', path: '/hr/satisfaction-survey', icon: ChatBubbleLeftRightIcon },
    { name: '手动触发', path: '/hr/monthly-automation', icon: BoltIcon },
    { name: '日志管理', path: '/hr/logs', icon: ClipboardDocumentListIcon },
  ],
  admin: [
    { name: '管理员工作台', path: '/hr/dashboard', icon: HomeIcon },
    { name: '考评工作台', path: '/manager/dashboard', icon: UserGroupIcon },
    { name: '数据分析', path: '/hr/analytics', icon: ChartBarIcon },
    { name: '数据管理', path: '/hr/data-io', icon: Squares2X2Icon },
    { name: '考核配置', path: '/hr/assessment-config', icon: Cog6ToothIcon },
    { name: '每月之星', path: '/hr/monthly-stars', icon: StarIcon },
    { name: '工资核对', path: '/hr/payroll-review', icon: DocumentCheckIcon },
    { name: '工资异议', path: '/hr/payroll-disputes', icon: ExclamationTriangleIcon },
    { name: '满意度统计', path: '/hr/satisfaction-survey', icon: ChatBubbleLeftRightIcon },
    { name: '手动触发', path: '/hr/monthly-automation', icon: BoltIcon },
    { name: '日志管理', path: '/hr/logs', icon: ClipboardDocumentListIcon },
  ],
};

export const MobileNav: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const location = useLocation();
  const { user, logout } = useAuthStore();

  const role = (user?.role || 'employee') as UserRole;
  const effectiveRoles = Array.isArray(user?.roles) && user.roles.length > 0 ? user.roles : [role];
  const canManageTeam = Boolean(user?.capabilities?.canManageTeam);
  const filteredItems = useMemo(() => {
    const baseItems = (role === 'employee' || role === 'manager') && canManageTeam
      ? roleNavItems.manager
      : role === 'manager' && !canManageTeam
        ? roleNavItems.employee
        : role === 'gm' && canManageTeam
      ? [
          { name: '管辖绩效', path: '/manager/dashboard', icon: UserGroupIcon },
          ...roleNavItems.gm,
        ]
      : roleNavItems[role] || roleNavItems.employee;
    const roleItems = (role === 'hr' || role === 'admin') && !canManageTeam
      ? baseItems.filter((item) => !item.path.startsWith('/manager/'))
      : baseItems;
    return roleItems;
  }, [canManageTeam, role]);
  const roleLabels = (() => {
    const profileLabels = [
      String(user?.position || '').trim(),
      user?.level ? getLevelLabel(user.level) : '',
    ].filter(Boolean);
    if (profileLabels.length > 0) return profileLabels;
    if (Array.isArray(user?.roleLabels) && user.roleLabels.length > 0) return user.roleLabels;
    if (effectiveRoles.length > 0) {
      const hasAdmin = effectiveRoles.includes('admin');
      const hasHr = effectiveRoles.includes('hr');
      const labels: string[] = [];
      if (hasAdmin || hasHr) labels.push(hasAdmin && hasHr ? 'HR/管理员' : hasAdmin ? '系统管理员' : '人力资源');
      effectiveRoles
        .filter((item) => item !== 'admin' && item !== 'hr')
        .forEach((item) => labels.push(
        item === 'gm' ? '总经理' :
        item === 'manager' ? '考评人' : '员工'
      ));
      return labels;
    }
    return [role === 'admin' ? '系统管理员' : role === 'hr' ? '人力资源' : role === 'gm' ? '总经理' : role === 'manager' ? '考评人' : '员工'];
  })();

  const toggleMenu = () => setIsOpen((prev) => !prev);
  const isActive = (path: string) => location.pathname === path || location.pathname.startsWith(`${path}/`);
  const handleLogout = () => {
    setIsOpen(false);
    logout();
  };

  return (
    <>
      <div className="md:hidden fixed top-0 left-0 right-0 h-16 bg-white border-b border-gray-200 flex items-center justify-between px-4 z-40">
        <h1 className="text-lg font-bold text-gray-900">绩效管理</h1>
        <button
          onClick={toggleMenu}
          className="p-2 rounded-md text-gray-600 hover:bg-gray-100"
          aria-label={isOpen ? '关闭菜单' : '打开菜单'}
        >
          {isOpen ? <XMarkIcon className="h-6 w-6" /> : <Bars3Icon className="h-6 w-6" />}
        </button>
      </div>

      {isOpen && (
        <div
          className="md:hidden fixed inset-0 bg-black bg-opacity-50 z-40"
          onClick={toggleMenu}
        />
      )}

      <div
        className={`md:hidden fixed top-0 left-0 h-full w-72 bg-white shadow-lg transform transition-transform duration-300 z-50 flex flex-col ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="p-4 border-b border-gray-200">
          <h2 className="text-xl font-bold text-gray-900">绩效管理</h2>
          {user && (
            <div className="mt-1">
              <p className="text-sm text-gray-700">{user.name}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {roleLabels.map((label) => (
                  <span key={label} className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
                    {label}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <nav className="p-4 flex-1 overflow-y-auto">
          <ul className="space-y-2">
            {filteredItems.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.path);

              return (
                <li key={item.path}>
                  <Link
                    to={item.path}
                    onClick={toggleMenu}
                    className={`flex items-center px-4 py-3 rounded-md transition-colors ${
                      active ? 'bg-blue-50 text-blue-700' : 'text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    <Icon className="h-5 w-5 mr-3" />
                    <span className="font-medium">{item.name}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="border-t border-gray-200 p-4">
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center rounded-md px-4 py-3 text-left font-medium text-red-600 transition-colors hover:bg-red-50"
          >
            <ArrowRightOnRectangleIcon className="mr-3 h-5 w-5" />
            <span>退出登录</span>
          </button>
        </div>
      </div>

      <div className="md:hidden fixed bottom-0 left-0 right-0 h-16 bg-white border-t border-gray-200 flex items-center justify-around z-30">
        {filteredItems.slice(0, 4).map((item) => {
          const Icon = item.icon;
          const active = isActive(item.path);

          return (
            <Link
              key={item.path}
              to={item.path}
              className={`flex flex-col items-center justify-center w-full h-full ${
                active ? 'text-blue-600' : 'text-gray-600'
              }`}
            >
              <Icon className="h-6 w-6" />
              <span className="text-[11px] mt-1">{item.name}</span>
            </Link>
          );
        })}
      </div>
    </>
  );
};
