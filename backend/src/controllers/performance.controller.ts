import { Request, Response } from 'express';
import fs from 'fs';
import { PerformanceModel } from '../models/performance.model';
import { EmployeeModel } from '../models/employee.model';
import { asyncHandler } from '../middleware/errorHandler';
import { scoreLevelThresholds, scoreToLevel } from '../utils/helpers';
import type { ScoreLevel } from '../types';
import { getPerformanceRankingConfig } from '../services/performanceRankingConfig.service';
import { AssessmentTemplateModel } from '../models/assessmentTemplate.model';
import { TodoModel } from '../models/todo.model';
import { NotificationModel } from '../models/notification.model';
import {
  isSelfAssessmentEligibleRecord,
  resolveAssessorId,
  resolveSelfAssessmentEligibility,
} from '../services/selfAssessmentEligibility.service';
import { syncPendingPerformanceAssessorsForEmployees } from '../services/performanceAssessorSync.service';
import { resolveTaskTemplateForEmployee, type ResolvedTaskTemplate } from '../services/taskTemplateResolver.service';
import { AssessmentPublicationModel } from '../models/assessmentPublication.model';
import { validateTaskCreationMonth } from '../utils/assessmentMonthGuard';
import { sanitizeUserText } from '../utils/sanitizeText';
import { SatisfactionSurveyService } from '../services/satisfactionSurvey.service';
import { SchedulerService } from '../services/scheduler.service';
import { isScopeExcludedRecord } from '../utils/performanceScope';
import '../middleware/auth'; // Request type extension

const normalizeStringArray = (input: unknown): string[] => {
  if (!Array.isArray(input)) return [];
  return input.map((item) => String(item).trim()).filter(Boolean);
};

const normalizeOptionalText = (input: unknown): string => {
  if (typeof input !== 'string') return '';
  return sanitizeUserText(input);
};

const NO_IMPROVEMENT_SUGGESTION_TEXTS = new Set([
  '无',
  '没有',
  '暂无',
  '暂时没有',
  '无建议',
  '无意见',
  '无合理化建议',
  '没有建议',
  '没有意见',
  '暂无建议',
  '暂无意见',
  'none',
  'no',
  'na',
  'n/a',
  'nil',
]);

const normalizeImprovementSuggestionText = (input: unknown): string => {
  const text = normalizeOptionalText(input);
  if (!text) return '';

  const compact = text
    .toLowerCase()
    .replace(/[\s。.!！,，、；;：:]/g, '');

  return NO_IMPROVEMENT_SUGGESTION_TEXTS.has(compact) ? '' : text;
};

const managerScoringLink = (month: string): string => `/manager/dashboard?month=${encodeURIComponent(month)}`;
const hrMonthlyAutomationLink = (month: string): string => `/hr/monthly-automation?month=${encodeURIComponent(month)}`;

const isValidMonthText = (month: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(month);

function hideUnpublishedScore(record: any): any {
  if (!record) return record;
  return {
    ...record,
    taskCompletion: null,
    initiative: null,
    projectFeedback: null,
    qualityImprovement: null,
    totalScore: null,
    normalizedScore: null,
    level: null,
    managerComment: '',
    nextMonthWorkArrangement: '',
    metricScores: undefined,
    evaluationKeywords: [],
    issueTypeTags: [],
    highlightTags: [],
    workTypeTags: [],
    improvementActionTags: [],
    issueAttributionTags: [],
    workloadTags: [],
    managerSuggestionTags: [],
    scoreEvidence: '',
    groupRank: 0,
    crossDeptRank: 0,
    departmentRank: 0,
    companyRank: 0,
    companyAverageScore: null,
    companyScoredCount: 0,
    departmentAverageScore: null,
    departmentScoredCount: 0,
    isPublished: false,
  };
}

function getBenchmarkUnitKey(record: any): string {
  const department = String(record?.department || '').trim();
  const subDepartment = String(record?.subDepartment || '').trim();
  return subDepartment ? `${department}/${subDepartment}` : department;
}

function averageScore(records: any[]): number | null {
  const scores = records
    .map((record) => Number(record.totalScore || 0))
    .filter((score) => Number.isFinite(score) && score > 0);
  if (scores.length === 0) return null;
  const avg = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  return Number(avg.toFixed(2));
}

async function addPublishedBenchmarks(record: any): Promise<any> {
  if (!record) return record;

  const monthRecords = await PerformanceModel.findByMonth(record.month);
  const scoredRecords = monthRecords.filter((item: any) => (
    (item.status === 'completed' || item.status === 'scored') &&
    Number(item.totalScore || 0) > 0 &&
    !isScopeExcludedRecord(item)
  ));
  const recordUnitKey = getBenchmarkUnitKey(record);
  const departmentRecords = scoredRecords.filter((item: any) => getBenchmarkUnitKey(item) === recordUnitKey);

  return {
    ...record,
    companyAverageScore: averageScore(scoredRecords),
    companyScoredCount: scoredRecords.length,
    departmentAverageScore: averageScore(departmentRecords),
    departmentScoredCount: departmentRecords.length,
  };
}

async function filterRecordsByPublication(records: any[]): Promise<any[]> {
  const months = Array.from(new Set(records.map((record) => String(record.month || '')).filter(Boolean)));
  const publishedEntries = await Promise.all(
    months.map(async (month) => [month, await AssessmentPublicationModel.isPublished(month)] as const)
  );
  const publishedByMonth = new Map(publishedEntries);
  return Promise.all(records.map(async (record) => (
    publishedByMonth.get(record.month)
      ? addPublishedBenchmarks({ ...record, isPublished: true })
      : hideUnpublishedScore(record)
  )));
}

async function ensurePerformanceReviewTodo(record: any, employeeName?: string) {
  if (!record || record.status !== 'submitted') return;
  const assessorId = String(record.assessorId || '').trim();
  if (!assessorId) return;

  const relatedId = TodoModel.performanceReviewRelatedId(String(record.id));
  const existingTodo = await TodoModel.findExisting(assessorId, 'performance_review', relatedId);
  if (existingTodo) return;

  const displayName = employeeName || record.employeeName || '下属';
  await TodoModel.create({
    employeeId: assessorId,
    type: 'performance_review',
    title: `评分${displayName}${record.month}月绩效`,
    description: `${displayName}已提交${record.month}月工作总结，请完成绩效评分。`,
    dueDate: record.deadline ? new Date(record.deadline) : undefined,
    link: managerScoringLink(String(record.month)),
    relatedId,
  });
}

export const performanceController = {
  // 获取当前用户的绩效记录
  getMyRecords: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: '未认证'
      });
    }

    const records = await PerformanceModel.findByEmployeeId(req.user.userId);
    const visibleRecords = await filterRecordsByPublication(records as any[]);
    res.json({
      success: true,
      data: visibleRecords
    });
  }),

  // 获取当前用户某月的绩效记录
  getMyRecordByMonth: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: '未认证'
      });
    }

    const { month } = req.params;
    const monthStr = Array.isArray(month) ? month[0] : month;
    const record = await PerformanceModel.findByEmployeeIdAndMonth(req.user.userId, monthStr);
    
    if (!record) {
      return res.json({
        success: true,
        data: null,
        message: '该月份暂无记录'
      });
    }

    const isPublished = await AssessmentPublicationModel.isPublished(monthStr);
    const visibleRecord = isPublished
      ? await addPublishedBenchmarks({ ...record, isPublished: true })
      : hideUnpublishedScore(record);

    res.json({
      success: true,
      data: visibleRecord
    });
  }),

  // 获取经理的评分记录（下属）
  // 支持 ?month=2026-01 查询单月
  // 支持 ?months=3 查询最近N个月
  // 不传参数返回所有历史数据
  getTeamRecords: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: '未认证'
      });
    }

    const { month, months } = req.query;
    let records = await PerformanceModel.findByAssessorId(
      req.user.userId, 
      month as string
    );
    
    // 如果指定了months参数，过滤最近N个月的数据
    if (months && !month) {
      const monthCount = parseInt(months as string, 10);
      if (!isNaN(monthCount) && monthCount > 0) {
        const now = new Date();
        const cutoffDate = new Date(now.getFullYear(), now.getMonth() - monthCount + 1, 1);
        const cutoffMonth = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}`;
        records = records.filter(r => r.month >= cutoffMonth);
      }
    }
    
    res.json({
      success: true,
      data: records
    });
  }),

  // 获取某月份的所有记录
  getRecordsByMonth: asyncHandler(async (req: Request, res: Response) => {
      const month = req.params.month as string;
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
      }
      const records = (await PerformanceModel.findByMonth(month)).filter((record) => !isScopeExcludedRecord(record));
      res.json({ success: true, data: records });
    }),

  // 获取全公司所有记录（总经理/HR用）
  getAllRecords: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: '未认证'
      });
    }

    const { month, months } = req.query;
    const monthFilter = typeof month === 'string' ? month.trim() : '';
    if (monthFilter && !/^\d{4}-\d{2}$/.test(monthFilter)) {
      return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
    }

    let records = monthFilter
      ? await PerformanceModel.findByMonth(monthFilter)
      : await PerformanceModel.findAll();
    records = records.filter((record) => !isScopeExcludedRecord(record));
    
    // 如果指定了months参数，过滤最近N个月的数据
    if (months && !monthFilter) {
      const monthCount = parseInt(months as string, 10);
      if (!isNaN(monthCount) && monthCount > 0) {
        const now = new Date();
        const cutoffDate = new Date(now.getFullYear(), now.getMonth() - monthCount + 1, 1);
        const cutoffMonth = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}`;
        records = records.filter(r => r.month >= cutoffMonth);
      }
    }
    
    res.json({
      success: true,
      data: records
    });
  }),

  // 获取某月每月之星提报汇总（HR/Admin/GM）
  getMonthlyStars: asyncHandler(async (req: Request, res: Response) => {
    const month = req.params.month as string;
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
    }

    const records = (await PerformanceModel.findByMonth(month)).filter((record) => !isScopeExcludedRecord(record));
    const monthlyStars = records
      .filter((record) => record.monthlyStarRecommended)
      .sort((a, b) => {
        const scoreDiff = (b.totalScore || 0) - (a.totalScore || 0);
        if (scoreDiff !== 0) return scoreDiff;
        return String(a.employeeName || a.employeeId).localeCompare(String(b.employeeName || b.employeeId));
      });

    res.json({
      success: true,
      data: monthlyStars
    });
  }),

  // 获取合理化建议汇总（匿名建议不返回提交人）
  getImprovementSuggestions: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: '未认证' });
    }

    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const scope = typeof req.query.scope === 'string' ? req.query.scope : 'all';
    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
    }

    const role = req.user.role;
    const isPrivileged = role === 'hr' || role === 'gm' || role === 'admin';
    const useTeamScope = !isPrivileged || scope === 'team';
    const records = useTeamScope
      ? await PerformanceModel.findByAssessorId(req.user.userId, month)
      : month
        ? await PerformanceModel.findByMonth(month)
        : await PerformanceModel.findAll();

    const suggestions = records
      .filter((record) => !isScopeExcludedRecord(record))
      .map((record) => ({
        id: record.id,
        month: record.month,
        suggestion: normalizeImprovementSuggestionText(record.improvementSuggestion),
        anonymous: record.suggestionAnonymous === true,
        employeeId: record.suggestionAnonymous ? '' : record.employeeId,
        employeeName: record.suggestionAnonymous ? '匿名提交' : (record.employeeName || ''),
        department: record.department || '',
        subDepartment: record.subDepartment || '',
        status: record.status,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt
      }))
      .filter((item) => item.suggestion.length > 0)
      .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));

    res.json({
      success: true,
      data: {
        month: month || null,
        scope: useTeamScope ? 'team' : 'all',
        totalCount: suggestions.length,
        namedCount: suggestions.filter((item) => !item.anonymous).length,
        anonymousCount: suggestions.filter((item) => item.anonymous).length,
        suggestions
      }
    });
  }),

  // 根据ID获取记录
  getRecordById: asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id as string;
    if (!id || id.trim() === '') {
      return res.status(400).json({ success: false, error: '记录ID不能为空' });
    }

    const record = await PerformanceModel.findById(id);
    
    if (!record) {
      return res.status(404).json({
        success: false,
        error: '记录不存在'
      });
    }

    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: '未认证'
      });
    }

    // 记录级权限边界：HR/GM/Admin 可查看全部；员工/经理仅可查看自己或下属相关记录
    const role = req.user.role;
    const userId = req.user.userId;
    const isPrivileged = role === 'hr' || role === 'gm' || role === 'admin';
    if (!isPrivileged) {
      const isSelf = record.employeeId === userId;
      let isManagerAllowed = false;

      if (role === 'manager') {
        // 经理权限只按“当前人事档案上下级树”判断，不再信历史 assessor_id。
        // 这样员工调岗/换上级后，旧考核人不能继续查看，新考核人能接手。
        isManagerAllowed = await EmployeeModel.isInManagerTeam(userId, record.employeeId);
      }

      if (!isSelf && !isManagerAllowed) {
        return res.status(403).json({
          success: false,
          error: '无权访问该绩效记录'
        });
      }
    }

    res.json({
      success: true,
      data: record
    });
  }),

  // 获取记录对应的评分模板（用于前端动态渲染评分表单）
  getRecordTemplate: asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id as string;
    if (!id || id.trim() === '') {
      return res.status(400).json({ success: false, error: '记录ID不能为空' });
    }

    if (!req.user) {
      return res.status(401).json({ success: false, error: '未认证' });
    }

    const record = await PerformanceModel.findById(id);
    if (!record) {
      return res.status(404).json({ success: false, error: '记录不存在' });
    }

    const role = req.user.role;
    const userId = req.user.userId;
    const isPrivileged = role === 'hr' || role === 'gm' || role === 'admin';
    const isSelf = record.employeeId === userId;
    const isManagerAllowed = role === 'manager'
      ? await EmployeeModel.isInManagerTeam(userId, record.employeeId)
      : false;
    if (!isPrivileged && !isSelf && !isManagerAllowed) {
      return res.status(403).json({ success: false, error: '无权访问该绩效记录模板' });
    }

    // 记录上已有模板ID，直接返回
    if (record.templateId) {
      const template = await AssessmentTemplateModel.findById(record.templateId, true);
      if (template) {
        return res.json({ success: true, data: template });
      }
    }

    // 记录没有模板ID（旧数据），返回null，前端降级为固定4项
    return res.json({ success: true, data: null, message: '该记录未绑定模板，使用默认评分项' });
  }),

  // 员工提交工作总结
  submitSummary: asyncHandler(async (req: Request, res: Response) => {
    const {
      month,
      summary,
      selfSummary,
      achievements,
      issues,
      nextMonthPlan,
      employeeIssueTags,
      resourceNeedTags,
      improvementSuggestion,
      suggestionAnonymous
    } = req.body;

    // 验证 month 格式
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: '月份格式错误' });
    }

    // 验证可选字段类型
    if (summary !== undefined && typeof summary !== 'string') {
      return res.status(400).json({ success: false, error: 'summary 必须是字符串' });
    }
    if (selfSummary !== undefined && typeof selfSummary !== 'string') {
      return res.status(400).json({ success: false, error: 'selfSummary 必须是字符串' });
    }
    if (achievements !== undefined && typeof achievements !== 'string') {
      return res.status(400).json({ success: false, error: 'achievements 必须是字符串' });
    }
    if (issues !== undefined && typeof issues !== 'string') {
      return res.status(400).json({ success: false, error: 'issues 必须是字符串' });
    }
    if (nextMonthPlan !== undefined && typeof nextMonthPlan !== 'string') {
      return res.status(400).json({ success: false, error: 'nextMonthPlan 必须是字符串' });
    }
    if (improvementSuggestion !== undefined && typeof improvementSuggestion !== 'string') {
      return res.status(400).json({ success: false, error: '合理化建议必须是字符串' });
    }
    if (suggestionAnonymous !== undefined && typeof suggestionAnonymous !== 'boolean') {
      return res.status(400).json({ success: false, error: '合理化建议匿名状态必须是布尔值' });
    }

    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: '未认证'
      });
    }

    // 支持两种格式:
    // 格式1: {month, summary, achievements, issues}
    // 格式2: {month, selfSummary, nextMonthPlan}
    let finalSelfSummary: string;
    let finalNextMonthPlan: string;
    
    if (summary !== undefined || achievements !== undefined || issues !== undefined) {
      // 格式1: 组合 summary, achievements, issues；先清洗再判空，避免纯空格/HTML 被当作有效提交。
      const parts = [];
      const cleanedSummary = sanitizeUserText(summary || '').trim();
      const cleanedAchievements = sanitizeUserText(achievements || '').trim();
      const cleanedIssues = sanitizeUserText(issues || '').trim();
      if (cleanedSummary) parts.push(`工作总结：${cleanedSummary}`);
      if (cleanedAchievements) parts.push(`主要成就：${cleanedAchievements}`);
      if (cleanedIssues) parts.push(`遇到的问题：${cleanedIssues}`);
      
      if (parts.length === 0) {
        return res.status(400).json({
          success: false,
          error: '工作总结内容不能为空（至少需要 summary、achievements 或 issues 之一）'
        });
      }
      
      finalSelfSummary = parts.join('\n\n');
      finalNextMonthPlan = sanitizeUserText(nextMonthPlan || '待补充').trim() || '待补充';
    } else if (selfSummary !== undefined) {
      // 格式2: 直接使用 selfSummary 和 nextMonthPlan；清洗后必须仍有正文。
      finalSelfSummary = sanitizeUserText(selfSummary).trim();
      finalNextMonthPlan = sanitizeUserText(nextMonthPlan || '待补充').trim() || '待补充';
    } else {
      return res.status(400).json({
        success: false,
        error: '工作总结不能为空（请提供 summary/achievements/issues 或 selfSummary）'
      });
    }


    if (!finalSelfSummary.trim()) {
      return res.status(400).json({
        success: false,
        error: '工作总结内容不能为空'
      });
    }

    // 获取员工信息
    const employee = await EmployeeModel.findById(req.user.userId);
    if (!employee) {
      return res.status(404).json({
        success: false,
        error: '员工不存在'
      });
    }

    const eligibility = await resolveSelfAssessmentEligibility(employee);
    if (!eligibility.canSubmitSelfSummary) {
      return res.status(403).json({
        success: false,
        error: '当前账号不在月度绩效自评范围内，无需提交工作总结和下月计划'
      });
    }

    const currentSurvey = await SatisfactionSurveyService.findCurrentSurvey(new Date());
    if (currentSurvey) {
      const surveyResponse = await SatisfactionSurveyService.getMyResponse(currentSurvey.id, employee.id);
      if (!surveyResponse) {
        return res.status(400).json({
          success: false,
          error: '本期有满意度调查，请先完成满意度调查后再提交工作总结'
        });
      }
    }

    // 必须先由月度任务生成流程创建空草稿，员工才能提交总结。
    // 否则会出现“没有生成考核任务，但员工仍可自己创建绩效记录”的幽灵任务。
    const existing = await PerformanceModel.findByEmployeeIdAndMonth(employee.id, month);
    if (!existing) {
      return res.status(400).json({
        success: false,
        error: '该月份绩效考核任务尚未生成，暂不能提交工作总结'
      });
    }
    if (isScopeExcludedRecord(existing)) {
      return res.status(400).json({
        success: false,
        error: '该月份已被标记为本期不参与绩效考核，无需提交工作总结'
      });
    }
    if (existing && existing.status !== 'draft') {
      return res.status(400).json({
        success: false,
        error: '该月份已提交过工作总结，不可重复提交'
      });
    }
    if (existing && (existing.selfSummary || existing.nextMonthPlan)) {
      return res.status(400).json({
        success: false,
        error: '该月份已存在工作总结草稿，请勿重复提交'
      });
    }

    // 绩效不再按员工级别拆分高/低分组，统一按组织与上级关系流转。
    const groupType = 'all';

    // 生成记录ID
    const recordId = `rec-${employee.id}-${month}`;

    const record = await PerformanceModel.saveSummary({
      id: recordId,
      employeeId: employee.id,
      assessorId: employee.managerId || '',
      month,
      selfSummary: finalSelfSummary,
      nextMonthPlan: finalNextMonthPlan,
      employeeIssueTags: normalizeStringArray(employeeIssueTags),
      resourceNeedTags: normalizeStringArray(resourceNeedTags),
      improvementSuggestion: normalizeImprovementSuggestionText(improvementSuggestion),
      suggestionAnonymous: suggestionAnonymous === true,
      groupType
    });

    await TodoModel.completeByRelatedId(
      'work_summary',
      TodoModel.performanceSummaryRelatedId(month),
      employee.id,
    );
    await ensurePerformanceReviewTodo(record, employee.name);

    res.status(201).json({
      success: true,
      data: record,
      message: '工作总结提交成功'
    });
  }),

  // 创建空记录（经理给未提交的员工评分时使用）
  createEmptyRecord: asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, month } = req.body;

    if (!employeeId || (typeof employeeId === 'string' && employeeId.trim() === '')) {
      return res.status(400).json({ success: false, error: '员工ID不能为空' });
    }
    if (!month || (typeof month === 'string' && month.trim() === '')) {
      return res.status(400).json({ success: false, error: '月份不能为空' });
    }
    const monthRangeError = validateTaskCreationMonth(String(month).trim(), { skipInTest: true });
    if (monthRangeError) {
      return res.status(400).json({ success: false, error: monthRangeError });
    }

    if (await AssessmentPublicationModel.isPublished(String(month).trim())) {
      return res.status(403).json({ success: false, error: '该月份已发布，无法创建空记录' });
    }

    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: '未认证'
      });
    }

    // 获取员工信息
    const employee = await EmployeeModel.findById(employeeId);
    if (!employee) {
      return res.status(404).json({
        success: false,
        error: '员工不存在'
      });
    }

    // 权限边界：只能给自己管辖树内的员工创建空记录；直接考核人仍以员工档案 manager_id 为准。
    const isInTeam = await EmployeeModel.isInManagerTeam(req.user.userId, employee.id);
    if (!isInTeam) {
      return res.status(403).json({
        success: false,
        error: '只能为自己的下属创建空记录'
      });
    }
    const activeEmployees = await EmployeeModel.findAll();
    const activeEmployeeIds = new Set(
      activeEmployees
        .filter((item: any) => !item.status || item.status === 'active')
        .map((item: any) => item.id)
    );
    const assessorId = resolveAssessorId(employee, activeEmployeeIds);
    if (!assessorId) {
      return res.status(400).json({
        success: false,
        error: '该员工未维护有效上级，无法创建绩效任务'
      });
    }

    const existing = await PerformanceModel.findByEmployeeIdAndMonth(employee.id, month);
    if (existing) {
      if (isScopeExcludedRecord(existing)) {
        return res.status(400).json({
          success: false,
          error: '该员工本期已被标记为不参与绩效考核，不能创建空记录或评分'
        });
      }
      if (
        existing.assessorId !== assessorId &&
        existing.status !== 'completed' &&
        existing.status !== 'scored'
      ) {
        const reassigned = await PerformanceModel.update(existing.id, { assessorId });
        return res.json({
          success: true,
          data: reassigned || existing,
          message: '绩效记录已按人事档案上级关系更新考核人'
        });
      }

      return res.json({
        success: true,
        data: existing,
        message: '绩效记录已存在'
      });
    }

    // 绩效不再按员工级别拆分高/低分组，统一按组织与上级关系流转。
    const groupType = 'all';

    // 生成记录ID
    const recordId = `rec-${employee.id}-${month}`;

    // 创建空记录
    const record = await PerformanceModel.saveSummary({
      id: recordId,
      employeeId: employee.id,
      assessorId,
      month,
      selfSummary: '',
      nextMonthPlan: '',
      groupType
    });

    res.json({
      success: true,
      data: record,
      message: '空记录创建成功'
    });
  }),

  // 经理/组长反馈员工已离职或本期不参与绩效：取消该员工本月任务，并加入考核排除名单。
  reportNonParticipation: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: '未认证' });
    }

    const employeeId = String(req.body?.employeeId || '').trim();
    const month = String(req.body?.month || '').trim();
    const reason = sanitizeUserText(req.body?.reason || '员工已离职，不参与本期绩效');

    if (!employeeId) {
      return res.status(400).json({ success: false, error: '员工ID不能为空' });
    }
    if (!month) {
      return res.status(400).json({ success: false, error: '月份不能为空' });
    }
    if (!isValidMonthText(month)) {
      return res.status(400).json({ success: false, error: '月份格式必须为 YYYY-MM' });
    }

    const employee = await EmployeeModel.findById(employeeId);
    if (!employee) {
      return res.status(404).json({ success: false, error: '员工不存在' });
    }

    const existingRecord = await PerformanceModel.findByEmployeeIdAndMonth(employeeId, month);
    const isPrivileged = req.user.role === 'gm' || req.user.role === 'admin';
    const isCurrentAssessor = existingRecord?.assessorId === req.user.userId;
    const isInTeam = isPrivileged || isCurrentAssessor || await EmployeeModel.isInManagerTeam(req.user.userId, employeeId);
    if (!isInTeam) {
      return res.status(403).json({ success: false, error: '只能反馈自己负责范围内的员工' });
    }

    try {
      const result = await SchedulerService.deletePerformanceTaskForEmployee(employeeId, month, {
        excludeFromAssessment: true,
        operatedBy: req.user.userId,
        reason,
      });

      const reporter = await EmployeeModel.findById(req.user.userId);
      const allEmployees = await EmployeeModel.findAll();
      const hrRecipients = allEmployees.filter((item) => (
        (item.role === 'hr' || item.role === 'admin') &&
        (!item.status || item.status === 'active') &&
        item.id !== req.user!.userId
      ));
      const notificationCount = await NotificationModel.createBatch(hrRecipients.map((recipient) => ({
        userId: recipient.id,
        type: 'system',
        title: `${employee.name} 被反馈不参与 ${month} 绩效`,
        content: `${reporter?.name || req.user!.userId}反馈：${employee.name} ${month} 不参与绩效。原因：${reason || '未填写'}。系统已取消该员工本月绩效任务并加入考核排除名单，请HR复核人事档案状态。`,
        link: hrMonthlyAutomationLink(month),
      })));

      return res.json({
        success: true,
        message: result.recordCancelled
          ? `已将 ${employee.name} 移出 ${month} 绩效考核，并通知HR复核`
          : `${employee.name} 的 ${month} 绩效任务不存在或已取消，已加入考核排除名单并通知HR复核`,
        data: {
          ...result,
          employeeName: employee.name,
          reason,
          notificationCount,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return res.status(message.includes('已发布') ? 409 : 400).json({ success: false, error: message, message });
    }
  }),

  // 经理评分
  submitScore: asyncHandler(async (req: Request, res: Response) => {
    const {
      id,
      taskCompletion,
      initiative,
      projectFeedback,
      qualityImprovement,
      managerComment,
      nextMonthWorkArrangement,
      evaluationKeywords,
      issueTypeTags,
      highlightTags,
      workTypeTags,
      improvementActionTags,
      issueAttributionTags,
      workloadTags,
      managerSuggestionTags,
      scoreEvidence,
      monthlyStarRecommended,
      monthlyStarCategory,
      monthlyStarReason,
      monthlyStarPublic,
      // 动态模板评分
      metricScores,
      expectedUpdatedAt,
    } = req.body;

    // 验证 id
    if (!id || (typeof id === 'string' && id.trim() === '')) {
      return res.status(400).json({ success: false, error: '记录ID不能为空' });
    }

    if (!req.user) {
      return res.status(401).json({ success: false, error: '未认证' });
    }

    // 权限边界：只能评分自己负责的记录
    let existing = await PerformanceModel.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: '记录不存在' });
    }

    if (await AssessmentPublicationModel.isPublished(existing.month)) {
      return res.status(403).json({ success: false, error: '该月份已发布，无法修改评分' });
    }

    // 允许经理对未提交总结的 draft 记录直接评分。
    // 业务口径：员工未提交总结时不再阻塞评分，记录仍保留空 selfSummary/nextMonthPlan，
    // 报表和详情页据此显示“未提交总结后由经理直接评分”。

    // 判断使用新版动态指标还是旧版固定4项
    let tc: number, ini: number, pf: number, qi: number;
    let totalScore: number;
    let processedMetricScores = existing.metricScores;

    if (Array.isArray(metricScores) && metricScores.length > 0) {
      // 新版：动态指标评分
      const seenMetricIds = new Set<string>();
      for (const ms of metricScores) {
        const metricId = String(ms.metricId || '').trim();
        const score = Number(ms.score);
        const weight = Number(ms.weight);
        if (!metricId) {
          return res.status(400).json({ success: false, error: '指标ID不能为空' });
        }
        if (seenMetricIds.has(metricId)) {
          return res.status(400).json({ success: false, error: `指标"${ms.metricName || metricId}"重复提交` });
        }
        seenMetricIds.add(metricId);
        if (isNaN(score) || score < 0.5 || score > 1.5) {
          return res.status(400).json({
            success: false,
            error: `指标"${ms.metricName}"分数范围0.5-1.5`
          });
        }
        if (!Number.isFinite(weight) || weight <= 0) {
          return res.status(400).json({ success: false, error: `指标"${ms.metricName || metricId}"权重必须大于0` });
        }
      }

      // 计算加权总分
      let weightedSum = 0;
      let totalWeight = 0;
      processedMetricScores = metricScores.map((ms: any) => {
        const score = Number(ms.score);
        const weight = Number(ms.weight);
        weightedSum += score * weight;
        totalWeight += weight;
        return {
          metricId: ms.metricId || '',
          metricName: ms.metricName || '',
          metricCode: ms.metricCode || '',
          weight,
          score,
          level: ms.level || 'L3',
          comment: ms.comment || ''
        };
      });

      if (totalWeight === 0) {
        return res.status(400).json({ success: false, error: '指标权重总和不能为0' });
      }

      totalScore = parseFloat((weightedSum / totalWeight).toFixed(2));
      // 兼容旧版字段：填默认值
      tc = 1.0; ini = 1.0; pf = 1.0; qi = 1.0;
    } else {
      // 旧版：固定4项评分
      tc = Number(taskCompletion);
      if (isNaN(tc) || tc < 0.5 || tc > 1.5) {
        return res.status(400).json({ success: false, error: '任务完成分数范围0.5-1.5' });
      }
      ini = Number(initiative);
      if (isNaN(ini) || ini < 0.5 || ini > 1.5) {
        return res.status(400).json({ success: false, error: '主动性分数范围0.5-1.5' });
      }
      pf = Number(projectFeedback);
      if (isNaN(pf) || pf < 0.5 || pf > 1.5) {
        return res.status(400).json({ success: false, error: '项目反馈分数范围0.5-1.5' });
      }
      qi = Number(qualityImprovement);
      if (isNaN(qi) || qi < 0.5 || qi > 1.5) {
        return res.status(400).json({ success: false, error: '质量改进分数范围0.5-1.5' });
      }
      totalScore = tc * 0.4 + ini * 0.3 + pf * 0.2 + qi * 0.1;
      // 兼容旧评分界面：即使经理使用四维固定评分，也同步写入 metric_scores，
      // 避免模板化报表/导出看到一批“已评分但动态指标为空”的记录。
      processedMetricScores = [
        { metricId: 'legacy-task-completion', metricName: '承担任务量及任务完成情况', metricCode: 'taskCompletion', weight: 40, score: tc, level: scoreToLevel(tc), comment: '' },
        { metricId: 'legacy-initiative', metricName: '主动性态度与遵守纪律', metricCode: 'initiative', weight: 30, score: ini, level: scoreToLevel(ini), comment: '' },
        { metricId: 'legacy-project-feedback', metricName: '参与项目经理的反馈情况', metricCode: 'projectFeedback', weight: 20, score: pf, level: scoreToLevel(pf), comment: '' },
        { metricId: 'legacy-quality-improvement', metricName: '工作质量意识与工作改进', metricCode: 'qualityImprovement', weight: 10, score: qi, level: scoreToLevel(qi), comment: '' },
      ];
    }

    // 验证评语和工作安排
    if (!managerComment || (typeof managerComment === 'string' && managerComment.trim() === '')) {
      return res.status(400).json({ success: false, error: '评语不能为空' });
    }
    if (!nextMonthWorkArrangement || (typeof nextMonthWorkArrangement === 'string' && nextMonthWorkArrangement.trim() === '')) {
      return res.status(400).json({ success: false, error: '工作安排不能为空' });
    }

    // HR 负责配置/发布/归档，不默认拥有评分权；评分只能由当前上下级链路内人员执行。
    const isPrivileged = req.user.role === 'gm' || req.user.role === 'admin';
    const isInTeam = isPrivileged
      ? true
      : await EmployeeModel.isInManagerTeam(req.user.userId, existing.employeeId);
    if (!isInTeam) {
      return res.status(403).json({
        success: false,
        error: '只能评分自己负责范围内的员工'
      });
    }

    if (existing.status !== 'completed' && existing.status !== 'scored') {
      await syncPendingPerformanceAssessorsForEmployees([existing.employeeId]);
      existing = await PerformanceModel.findById(id) || existing;
    }

    const isAdjustingCompletedScore = existing.status === 'completed' || existing.status === 'scored';
    const expectedUpdatedAtValue = typeof expectedUpdatedAt === 'string' && expectedUpdatedAt.trim()
      ? expectedUpdatedAt.trim()
      : undefined;
    if (isAdjustingCompletedScore && !expectedUpdatedAtValue) {
      return res.status(409).json({
        success: false,
        error: '该绩效记录已完成评分。请刷新页面后再调整，避免覆盖他人的评分。'
      });
    }

    // 上级可以复核/调整下级经理负责的评分；未完成记录的直接考核人由同步服务按当前 manager_id 维护，
    // 不在这里改成“当前登录人”，避免上级复核时覆盖直属考核人。
    const roundedTotalScore = parseFloat(totalScore.toFixed(2));
    const evidenceText = sanitizeUserText(scoreEvidence);
    const starRecommended = monthlyStarRecommended === true;
    const starCategory = sanitizeUserText(monthlyStarCategory);
    const starReason = sanitizeUserText(monthlyStarReason);
    // 每月之星只做部门经理提报和 HR 汇总，不走审批/公示；历史字段保留为兼容位。
    const starPublic = true;

    if ((roundedTotalScore >= scoreLevelThresholds.L5 || roundedTotalScore < scoreLevelThresholds.L2) && evidenceText.length < 10) {
      return res.status(400).json({
        success: false,
        error: '评分为L5优秀或L1不合格时，必须填写不少于10个字的具体事实依据'
      });
    }

    if (starRecommended && (!starCategory || starReason.length < 10)) {
      return res.status(400).json({
        success: false,
        error: '提报每月之星时，必须选择提报类型并填写不少于10个字的提报理由'
      });
    }

    const record = await PerformanceModel.submitScore({
      id,
      taskCompletion: tc,
      initiative: ini,
      projectFeedback: pf,
      qualityImprovement: qi,
      totalScore: roundedTotalScore,
      level: scoreToLevel(totalScore),
      managerComment: sanitizeUserText(managerComment),
      nextMonthWorkArrangement: sanitizeUserText(nextMonthWorkArrangement),
      evaluationKeywords: normalizeStringArray(evaluationKeywords),
      issueTypeTags: normalizeStringArray(issueTypeTags),
      highlightTags: normalizeStringArray(highlightTags),
      workTypeTags: normalizeStringArray(workTypeTags),
      improvementActionTags: normalizeStringArray(improvementActionTags),
      issueAttributionTags: normalizeStringArray(issueAttributionTags),
      workloadTags: normalizeStringArray(workloadTags),
      managerSuggestionTags: normalizeStringArray(managerSuggestionTags),
      scoreEvidence: evidenceText,
      monthlyStarRecommended: starRecommended,
      monthlyStarCategory: starRecommended ? starCategory : '',
      monthlyStarReason: starRecommended ? starReason : '',
      monthlyStarPublic: starPublic,
      // 动态模板评分
      templateId: existing.templateId || undefined,
      templateName: existing.templateName || undefined,
      departmentType: existing.departmentType || undefined,
      metricScores: processedMetricScores || undefined,
      expectedUpdatedAt: isAdjustingCompletedScore ? expectedUpdatedAtValue : undefined
    });

    if (!record) {
      const stillExists = await PerformanceModel.findById(id);
      if (!stillExists) {
        return res.status(404).json({ success: false, error: '记录不存在' });
      }
      return res.status(409).json({
        success: false,
        error: '评分已被其他请求更新，请刷新后再提交。'
      });
    }

    await TodoModel.completeByRelatedId(
      'work_summary',
      TodoModel.performanceSummaryRelatedId(record.month),
      record.employeeId,
    );
    await TodoModel.completeByRelatedId(
      'performance_review',
      TodoModel.performanceReviewRelatedId(record.id),
    );

    await NotificationModel.create({
      userId: record.employeeId,
      type: 'system',
      title: `${record.month} 绩效评分已完成`,
      content: `${record.month} 绩效评分已完成，HR 正式发布后即可在“我的绩效”查看结果。`,
      link: `/employee/dashboard?month=${record.month}`,
    });

    // 最后一名员工完成评分后，自动给指定管理层发送月度综合绩效报告。
    // 这里采用非阻塞触发，避免企业微信发送波动影响经理提交评分。
    void SchedulerService.sendMonthlyCompletionReportIfReady(record.month).catch((error) => {
      console.warn(`[Performance] 发送 ${record.month} 全员完成综合报告失败:`, error);
    });

    res.json({
      success: true,
      data: record,
      message: '评分提交成功'
    });
  }),

  // 删除记录
  deleteRecord: asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id as string;
    if (!id || id.trim() === '') {
      return res.status(400).json({ success: false, error: '记录ID不能为空' });
    }

    const existing = await PerformanceModel.findById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: '记录不存在'
      });
    }

    if (await AssessmentPublicationModel.isPublished(existing.month)) {
      return res.status(409).json({
        success: false,
        error: '该月份绩效结果已发布，如需删除请先取消发布'
      });
    }

    const success = await PerformanceModel.delete(id);
    
    if (!success) {
      return res.status(404).json({
        success: false,
        error: '记录不存在'
      });
    }

    res.json({
      success: true,
      message: '记录删除成功'
    });
  }),

  // 按月份删除记录（HR）
  deleteRecordsByMonth: asyncHandler(async (req: Request, res: Response) => {
    const month = req.params.month as string;
    const { confirm, force } = (req.body || {}) as { confirm?: string; force?: boolean };

    // 验证月份格式
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
    }

    // 验证确认信息
    if (!confirm || String(confirm).trim() === '') {
      return res.status(400).json({ success: false, error: '请填写确认信息' });
    }

    // 必须输入目标月份作为确认
    if (String(confirm).trim() !== month) {
      return res.status(400).json({
        success: false,
        error: '确认信息不匹配，请输入要删除的月份（YYYY-MM）'
      });
    }

    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const isPastMonth = month < currentMonth;
    if (isPastMonth && !force) {
      return res.status(400).json({
        success: false,
        error: '删除历史月份需要二次确认（force=true）'
      });
    }

    if (await AssessmentPublicationModel.isPublished(month)) {
      return res.status(409).json({
        success: false,
        error: '该月份绩效结果已发布，如需删除请先取消发布'
      });
    }

    const deletedCount = await PerformanceModel.deleteByMonth(month);
    const deletedTodoCount = await TodoModel.deletePerformanceRelated(month);
    const deletedNotificationCount = await NotificationModel.deletePerformanceRelated(month);

    res.json({
      success: true,
      message: `已删除 ${month} 共 ${deletedCount} 条绩效记录，并清理关联待办/通知`,
      data: { month, deletedCount, deletedTodoCount, deletedNotificationCount }
    });
  }),

  // 删除全部记录（HR）
  deleteAllRecords: asyncHandler(async (req: Request, res: Response) => {
    const { confirm, force } = (req.body || {}) as { confirm?: string; force?: boolean };

    if (!confirm || confirm.trim() === '') {
      return res.status(400).json({ success: false, error: '请填写确认信息' });
    }

    if (confirm !== 'DELETE ALL' || !force) {
      return res.status(400).json({
        success: false,
        error: '删除全部记录需要输入 "DELETE ALL" 并二次确认（force=true）'
      });
    }

    const deletedCount = await PerformanceModel.deleteAll();
    const deletedTodoCount = await TodoModel.deletePerformanceRelated();
    const deletedNotificationCount = await NotificationModel.deletePerformanceRelated();

    res.json({
      success: true,
      message: `已删除全部绩效记录，共 ${deletedCount} 条，并清理关联待办/通知`,
      data: { deletedCount, deletedTodoCount, deletedNotificationCount }
    });
  }),

  uploadInterviewForm: asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const file = (req as Request & { file?: Express.Multer.File }).file;

    if (!req.user) {
      if (file?.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
      return res.status(401).json({ success: false, error: '未认证' });
    }

    if (!file) {
      return res.status(400).json({ success: false, error: '请上传绩效面谈表文件' });
    }

    const existing = await PerformanceModel.findById(id);
    if (!existing) {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      return res.status(404).json({ success: false, error: '记录不存在' });
    }

    if (await AssessmentPublicationModel.isPublished(existing.month)) {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      return res.status(403).json({ success: false, error: '该月份已发布，不能再上传面谈表' });
    }

    // HR 负责配置/发布/归档，不默认拥有评分权；评分只能由当前上下级链路内人员执行。
    const isPrivileged = req.user.role === 'gm' || req.user.role === 'admin';
    const isInTeam = isPrivileged
      ? true
      : await EmployeeModel.isInManagerTeam(req.user.userId, existing.employeeId);
    if (!isInTeam) {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      return res.status(403).json({ success: false, error: '只能为自己负责范围内的员工上传面谈表' });
    }

    const attachment = {
      filename: file.filename,
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      uploadedBy: req.user.userId,
      uploadedAt: new Date(),
      path: file.path,
    };

    const record = await PerformanceModel.updateInterviewFormAttachment(id, attachment);
    return res.json({
      success: true,
      data: record,
      message: '绩效面谈表上传成功'
    });
  }),

  // HR批量生成绩效任务
  generateTasks: asyncHandler(async (req: Request, res: Response) => {
    const { month } = req.body;

    // 验证月份格式
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
    }
    const monthRangeError = validateTaskCreationMonth(String(month).trim(), { skipInTest: true });
    if (monthRangeError) {
      return res.status(400).json({ success: false, error: monthRangeError });
    }
    if (await AssessmentPublicationModel.isPublished(month)) {
      return res.status(409).json({
        success: false,
        error: '该月份绩效结果已发布，不能重新生成考核任务'
      });
    }
    
    // 获取所有需要考评的员工：只看人事档案上下级关系。
    // 有有效 manager_id 才生成任务；上级缺失/自指/无效时不兜底到任何人，避免系统猜错考核关系。
    const allEmployees = await EmployeeModel.findAll();
    const rankingConfig = await getPerformanceRankingConfig();
    const validIds = new Set<string>(
      allEmployees
        .filter((e: any) => !e.status || e.status === 'active')
        .map((e: any) => e.id)
    );
    const assessableEmployees = allEmployees
      .filter((e: any) => isSelfAssessmentEligibleRecord(e, rankingConfig, { validEmployeeIds: validIds }));

    const templateByEmployeeId = new Map<string, ResolvedTaskTemplate>();
    const missingTemplateEmployees: Array<{
      employeeId: string;
      name: string;
      department?: string;
      subDepartment?: string;
    }> = [];

    for (const employee of assessableEmployees) {
      const template = await resolveTaskTemplateForEmployee(employee, rankingConfig);
      if (template) {
        templateByEmployeeId.set(employee.id, template);
      } else {
        missingTemplateEmployees.push({
          employeeId: employee.id,
          name: employee.name,
          department: employee.department,
          subDepartment: employee.subDepartment,
        });
      }
    }

    if (missingTemplateEmployees.length > 0) {
      return res.status(400).json({
        success: false,
        error: `还有 ${missingTemplateEmployees.length} 名参与考核员工没有可用考核模板，请先在考核范围/模板配置中选择模板`,
        data: {
          missingCount: missingTemplateEmployees.length,
          examples: missingTemplateEmployees.slice(0, 20),
        },
      });
    }
    
    let createdCount = 0;
    let skippedCount = 0;
    
    for (const employee of assessableEmployees) {
      // 检查是否已存在记录
      const existing = await PerformanceModel.findByEmployeeIdAndMonth(employee.id, month);
      if (existing) {
        skippedCount++;
        continue;
      }
      
      // 绩效不再按员工级别拆分高/低分组。
      const groupType = 'all';

      const assessorId = resolveAssessorId(employee, validIds);
      if (!assessorId) {
        skippedCount++;
        continue;
      }
      
      // 模板已经在生成前统一校验过；这里直接使用校验后的结果，避免生成“无模板任务”。
      const template = templateByEmployeeId.get(employee.id);
      
      const recordId = `rec-${employee.id}-${month}`;
      
      await PerformanceModel.saveSummary({
        id: recordId,
        employeeId: employee.id,
        assessorId,
        month,
        selfSummary: '',
        nextMonthPlan: '',
        groupType,
        templateId: template?.id || null,
        templateName: template?.name || null,
        departmentType: template?.departmentType || null
      });
      
      createdCount++;
    }
    
    res.json({
      success: true,
      message: `成功生成 ${createdCount} 条绩效任务，跳过 ${skippedCount} 条已存在记录`,
      data: { createdCount, skippedCount, total: assessableEmployees.length }
    });
  }),

  // 获取绩效统计数据（用于导出）
  getStatsByMonth: asyncHandler(async (req: Request, res: Response) => {
    const month = req.params.month as string;

    // 验证月份格式
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: '月份格式错误，应为YYYY-MM' });
    }

    const rankingConfig = await getPerformanceRankingConfig();
    const allEmployees = await EmployeeModel.findAll();
    const validIds = new Set<string>(
      allEmployees
        .filter((emp: any) => !emp.status || emp.status === 'active')
        .map((emp: any) => emp.id)
    );
    const employees = allEmployees
      .filter((emp: any) => isSelfAssessmentEligibleRecord(emp, rankingConfig, { validEmployeeIds: validIds }));
    const eligibleEmployeeIds = new Set(employees.map((emp: any) => emp.id));
    const records = (await PerformanceModel.findByMonth(month))
      .filter((record: any) => eligibleEmployeeIds.has(record.employeeId) && !isScopeExcludedRecord(record));
    
    // 按部门统计
    const deptStats = new Map<string, {
      department: string;
      scores: number[];
      employees: any[];
    }>();
    
    employees.forEach((emp: any) => {
      const dept = emp?.department || '未知部门';
      if (!deptStats.has(dept)) {
        deptStats.set(dept, { department: dept, scores: [], employees: [] });
      }

      const record = records.find((r: any) => r.employeeId === emp.id);
      const deptData = deptStats.get(dept)!;
      if (record && record.totalScore > 0) {
        deptData.scores.push(record.totalScore);
      }
      deptData.employees.push({
        name: emp?.name || record?.employeeName,
        subDepartment: emp?.subDepartment || '',
        employeeLevel: emp?.level || '',
        totalScore: record?.totalScore || 0,
        status: record?.status || 'not_submitted',
        scoreLevel: record?.level
      });
    });

    // 转换为数组
    const stats = Array.from(deptStats.values()).map(dept => ({
      department: dept.department,
      totalEmployees: dept.employees.length,
      scoredCount: dept.scores.length,
      averageScore: dept.scores.length > 0 
        ? parseFloat((dept.scores.reduce((a, b) => a + b, 0) / dept.scores.length).toFixed(2))
        : 0,
      excellentCount: dept.scores.filter(s => s >= 1.2).length,
      goodCount: dept.scores.filter(s => s >= 1.0 && s < 1.2).length,
      normalCount: dept.scores.filter(s => s >= 0.8 && s < 1.0).length,
      needImprovementCount: dept.scores.filter(s => s < 0.8).length,
      employees: dept.employees
    }));
    
    res.json({
      success: true,
      data: {
        month,
        summary: stats,
        records: records
      }
    });
  })
};
