import React, { useState } from 'react';
import type { AuthMeResponse, UserDTO } from '@teachcub/shared';
import { AlertCircle, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { deriveAuthApeState } from '../avatar/ape-state';
import { TeloLogo } from './BotAvatar';

interface AuthPageProps {
  authModes: AuthMeResponse['authModes'];
  onAuthenticated: (user: UserDTO) => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({ authModes, onAuthenticated }) => {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSwitchTab = (next: 'login' | 'register') => {
    setTab(next);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedUser = username.trim();
    if (!trimmedUser) {
      setError('请输入用户名');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    if (tab === 'register') {
      if (password.length < 6) {
        setError('密码长度至少为 6 位');
        return;
      }
      if (password !== confirmPassword) {
        setError('两次输入的密码不一致');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (tab === 'login') {
        const res = await api.authLogin({ username: trimmedUser, password });
        onAuthenticated(res.user);
      } else {
        const res = await api.authRegister({
          username: trimmedUser,
          password,
          displayName: displayName.trim() || undefined
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('无法连接到服务，请确认后端已启动');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <div
            className="auth-logo-wrap"
            style={{ background: 'transparent', boxShadow: 'none', border: 'none', padding: 0 }}
          >
            <TeloLogo
              size={54}
              motion="interactive"
              follow="page"
              state={deriveAuthApeState({
                submitting,
                hasError: Boolean(error),
                passwordFocused
              })}
              seed="auth-hero"
            />
          </div>
          <h1>Telo</h1>
          <p>高校 AI 工作伙伴 · 独立账号登录</p>
        </div>

        <div className="seg-control auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'login'}
            className={`seg-btn ${tab === 'login' ? 'active' : ''}`}
            onClick={() => handleSwitchTab('login')}
          >
            账号登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'register'}
            className={`seg-btn ${tab === 'register' ? 'active' : ''}`}
            onClick={() => handleSwitchTab('register')}
          >
            注册新账号
          </button>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <div>
            <label className="field-label" htmlFor="auth-username">
              用户名
            </label>
            <input
              id="auth-username"
              className="field-input"
              type="text"
              autoComplete="username"
              placeholder={tab === 'login' ? '请输入用户名' : '设置登录用户名'}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              autoFocus
            />
          </div>

          {tab === 'register' && (
            <div>
              <label className="field-label" htmlFor="auth-display-name">
                显示名称（选填）
              </label>
              <input
                id="auth-display-name"
                className="field-input"
                type="text"
                autoComplete="name"
                placeholder="例如：张老师 / 教研组"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={submitting}
              />
            </div>
          )}

          <div>
            <label className="field-label" htmlFor="auth-password">
              密码
            </label>
            <div style={{ position: 'relative' }}>
              <input
                id="auth-password"
                className="field-input"
                style={{ paddingRight: 36 }}
                type={showPwd ? 'text' : 'password'}
                autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                placeholder={tab === 'login' ? '请输入密码' : '至少 6 位字符'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onFocus={() => setPasswordFocused(true)}
                onBlur={() => setPasswordFocused(false)}
                disabled={submitting}
              />
              <button
                type="button"
                className="icon-btn"
                style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)' }}
                onClick={() => setShowPwd((v) => !v)}
                aria-label={showPwd ? '隐藏密码' : '显示密码'}
              >
                {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          {tab === 'register' && (
            <div>
              <label className="field-label" htmlFor="auth-confirm-password">
                确认密码
              </label>
              <input
                id="auth-confirm-password"
                className="field-input"
                type={showPwd ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="请再次输入密码"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onFocus={() => setPasswordFocused(true)}
                onBlur={() => setPasswordFocused(false)}
                disabled={submitting}
              />
            </div>
          )}

          {error && (
            <div className="auth-error" role="alert">
              <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="btn primary auth-submit" disabled={submitting}>
            {submitting ? (
              <>
                <Loader2 size={15} className="spin" />
                {tab === 'login' ? '正在登录...' : '正在注册...'}
              </>
            ) : tab === 'login' ? (
              '登录工作台'
            ) : (
              '注册并进入工作台'
            )}
          </button>

          {tab === 'login' && authModes.desktopLocalAutoLogin && (
            <button
              type="button"
              className="btn auth-submit auth-local-reentry"
              style={{ marginTop: 2 }}
              disabled={submitting}
              onClick={async () => {
                setError('');
                setSubmitting(true);
                try {
                  const res = await api.desktopLocalLogin();
                  onAuthenticated(res.user);
                } catch (err) {
                  setError(err instanceof Error ? err.message : '本机直进失败，请使用账号密码登录');
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              <ShieldCheck size={15} />
              一键进入本机工作台
            </button>
          )}

          {tab === 'login' && authModes.campusSsoEnabled && (
            <button
              type="button"
              className="btn auth-submit"
              style={{ marginTop: 2 }}
              onClick={() =>
                setError(
                  '高校统一身份认证通道已开启：对接学校正式认证中心地址后，点击此处将直接跳转校园单点登录。当前本机演示可使用上方独立账号登录。'
                )
              }
            >
              <ShieldCheck size={15} />
              {authModes.campusSsoName
                ? `使用 ${authModes.campusSsoName} 登录`
                : '使用高校统一身份认证登录'}
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
