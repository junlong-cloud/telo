import React from 'react';
import { ArrowLeft, BookOpen, Clock, PanelLeftOpen, Puzzle, ShieldCheck, Users } from 'lucide-react';
import type { NavRoute } from './Sidebar';

interface UpcomingPageProps {
  route: string;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onBackToChat: () => void;
}

const PAGE_META: Record<
  string,
  {
    title: string;
    subtitle: string;
    version: string;
    icon: React.ReactNode;
    description: string;
    highlights: string[];
  }
> = {
  experts: {
    title: '专家·助手',
    subtitle: '高校教学、科研、办公与学工场景的专职智能体角色库',
    version: 'v0.2.0',
    icon: <Users size={18} />,
    description: '该模块将在 v0.2.0 正式上线，内置面向高校场景的 12 位预置专家与助手角色，支持一键带入对话上下文。',
    highlights: [
      '覆盖课程教案设计、科研文献研读、课题申报辅导、学工事务处理等高频高校角色',
      '支持在对话输入框直接切换专家视角，自动装配领域规范与输出模板',
      '当前 v0.1.0 可在「设置 → 全局指令」中配置你的常用学科背景与写作要求'
    ]
  },
  skills: {
    title: '技能·插件',
    subtitle: '可按需启停的教学科研技能包与外部工具扩展中心',
    version: 'v0.2.0',
    icon: <Puzzle size={18} />,
    description: '该模块将在 v0.2.0 正式上线，提供 21 项高校教学与科研技能包及插件启停管理能力。',
    highlights: [
      '涵盖教学大纲生成、试卷命题审校、学术论文润色、表格数据整理等标准化技能',
      '支持按项目或会话灵活启停，并结合权限策略保障工作区文件安全',
      '当前 v0.1.0 已开放工作区文件读写工具与对话内权限确认机制'
    ]
  },
  kb: {
    title: '知识库',
    subtitle: '面向院系、课程与个人课题的结构化资料检索中心',
    version: 'v0.2.0',
    icon: <BookOpen size={18} />,
    description: '该模块将在 v0.2.0 正式上线，支持建立独立的教学与科研知识库，并在对话中按需挂载检索。',
    highlights: [
      '支持按课程、课题、个人资料建立多知识库分组与文档切分索引',
      '支持在对话底部选择挂载知识库，并结合「增强提示词」提升检索精度',
      '当前 v0.1.0 可先在右侧「文件管理器」上传或新建项目文档供对话直接读取'
    ]
  },
  scheduled: {
    title: '定时任务',
    subtitle: '按计划自动运行的周期汇报、资料巡检与教研提醒任务',
    version: 'v0.3.0',
    icon: <Clock size={18} />,
    description: '该模块将在 v0.3.0 正式上线，支持设置周期触发规则并把每次执行结果自动沉淀到指定项目。',
    highlights: [
      '支持每日/每周定时汇总项目更新、生成教学科研周报草稿',
      '支持查看历史运行日志、失败告警与一键手动试跑',
      '当前版本可先在对话工作台中使用「目标」模式手动执行阶段性任务'
    ]
  },
  admin: {
    title: '管理后台',
    subtitle: '高校租户的用户管理、角色权限、专家技能上下架与配额治理中心',
    version: 'v0.3.0',
    icon: <ShieldCheck size={18} />,
    description: '该模块仅向管理员账号开放，支持统一管控学校用户、共享知识库授权、模型配额策略与高校统一身份认证。',
    highlights: [
      '支持用户建档、启用/停用、角色调整与按人分配可用专家目录',
      '支持共享知识库成员授权与每日消息配额治理',
      '支持配置高校统一身份认证（CAS / OAuth2 / OIDC）入口开关'
    ]
  }
};

export const UpcomingPage: React.FC<UpcomingPageProps> = ({
  route,
  sidebarCollapsed,
  onExpandSidebar,
  onBackToChat
}) => {
  const meta = PAGE_META[route];

  return (
    <main className="main-pane">
      <header className="conversation-topbar">
        <div className="topbar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              title="展开侧边栏 (Ctrl+B)"
              onClick={onExpandSidebar}
            >
              <PanelLeftOpen size={16} />
            </button>
          )}
          <div className="topbar-breadcrumb">
            <span className="crumb-title">{meta.title}</span>
            <span className="badge brand">将在 {meta.version} 上线</span>
          </div>
        </div>
        <button type="button" className="btn sm" onClick={onBackToChat}>
          <ArrowLeft size={14} />
          返回对话
        </button>
      </header>

      <div className="route-scroll">
        <div className="page-frame">
          <div className="page-header">
            <div className="page-title-block">
              <span className="page-title-icon">{meta.icon}</span>
              <div>
                <h1 className="page-title">{meta.title}</h1>
                <p className="page-subtitle">{meta.subtitle}</p>
              </div>
            </div>
          </div>

          <div className="empty-panel">
            <div className="empty-panel-icon">{meta.icon}</div>
            <span className="badge brand">计划于 {meta.version} 上线</span>
            <h2 className="empty-panel-title">「{meta.title}」正在排期建设中</h2>
            <p className="empty-panel-desc">{meta.description}</p>

            <div className="roadmap-list">
              {meta.highlights.map((item, idx) => (
                <div key={idx} className="roadmap-item">
                  <span className="roadmap-dot" />
                  <span>{item}</span>
                </div>
              ))}
            </div>

            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn primary" onClick={onBackToChat}>
                <ArrowLeft size={14} />
                切回对话工作台
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
};
