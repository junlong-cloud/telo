import React from 'react';
import type { UserDTO } from '@teachcub/shared';
import {
  BookOpen,
  Clock,
  FolderOpen,
  LayoutList,
  LogOut,
  MessageCircle,
  Moon,
  Settings,
  Shield,
  Sun,
  Users
} from 'lucide-react';
import { TeloLogo } from './BotAvatar';

export type NavRoute = 'messages' | 'chat' | 'members' | 'files' | 'kb' | 'scheduled' | 'admin';

interface NavRailProps {
  user: UserDTO;
  route: NavRoute;
  runningCount: number;
  hasUpdateBadge?: boolean;
  resolvedTheme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigate: (route: NavRoute) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export const NavRail: React.FC<NavRailProps> = ({
  user,
  route,
  runningCount,
  hasUpdateBadge = false,
  resolvedTheme,
  onToggleTheme,
  onNavigate,
  onOpenSettings,
  onLogout
}) => {
  const initial = (user.displayName || user.username || 'T').slice(0, 1).toUpperCase();

  const navItems: Array<{ id: NavRoute; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'messages', label: '消息', icon: <MessageCircle size={19} />, badge: runningCount || undefined },
    { id: 'chat', label: '会话', icon: <LayoutList size={19} /> },
    { id: 'members', label: '成员', icon: <Users size={19} /> },
    { id: 'files', label: '文件', icon: <FolderOpen size={19} /> },
    { id: 'kb', label: '知识库', icon: <BookOpen size={19} /> },
    { id: 'scheduled', label: '定时', icon: <Clock size={19} /> }
  ];

  return (
    <nav className="telo-rail" aria-label="主功能导航栏">
      <div className="telo-rail-top">
        <button
          type="button"
          className="telo-rail-brand"
          title="Telo v0.18.0 · 高校 AI 工作伙伴"
          onClick={() => onNavigate('messages')}
        >
          <TeloLogo
            size={30}
            motion="alive"
            state={runningCount > 0 ? 'working' : 'idle'}
            seed="nav-brand"
          />
        </button>

        <div className="telo-rail-items">
          {navItems.map((item) => {
            const active = route === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`telo-rail-btn ${active ? 'active' : ''}`}
                title={item.label}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
              >
                {item.icon}
                {item.badge ? <span className="telo-rail-dot" title="有助手正在执行" /> : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="telo-rail-bottom">
        {user.role === 'admin' && (
          <button
            type="button"
            className={`telo-rail-btn ${route === 'admin' ? 'active' : ''}`}
            title="管理后台"
            aria-label="管理后台"
            onClick={() => onNavigate('admin')}
          >
            <Shield size={18} />
          </button>
        )}
        <button
          type="button"
          className="telo-rail-btn"
          title={resolvedTheme === 'dark' ? '切换至日间纸白模式' : '切换至夜间暖炭模式'}
          aria-label={resolvedTheme === 'dark' ? '切换至日间纸白模式' : '切换至夜间暖炭模式'}
          onClick={onToggleTheme}
        >
          {resolvedTheme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button
          type="button"
          className="telo-rail-btn"
          title={hasUpdateBadge ? '设置（发现新版本可升级）' : '设置'}
          aria-label="设置"
          onClick={onOpenSettings}
        >
          <Settings size={18} />
          {hasUpdateBadge && <span className="telo-rail-dot" title="发现新版本" />}
        </button>
        <button
          type="button"
          className="telo-rail-user"
          title={`${user.displayName || user.username} · 点击退出登录`}
          aria-label="退出登录"
          onClick={onLogout}
        >
          <span className="telo-rail-user-avatar">{initial}</span>
          <span className="telo-rail-user-logout">
            <LogOut size={11} />
          </span>
        </button>
      </div>
    </nav>
  );
};
