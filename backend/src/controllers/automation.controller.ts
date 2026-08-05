import { Request, Response } from 'express';
import { asyncHandler } from '../middleware/errorHandler';
import { SchedulerService } from '../services/scheduler.service';
import { ProgressMonitorService } from '../services/progressMonitor.service';
import { AssessmentPublicationModel } from '../models/assessmentPublication.model';
import { formatPublicationReadinessMessage, validatePublicationReadiness } from '../services/publicationReadiness.service';
import { DemoDataService } from '../services/demoData.service';
import { validateTaskCreationMonth } from '../utils/assessmentMonthGuard';
import { query } from '../config/database';
import logger from '../config/logger';
import { randomUUID } from 'crypto';
import { NotificationModel } from '../models/notification.model';

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
type AutomationJobType = 'generate_tasks' | 'send_reminders' | 'publish_results' | 'generate_demo_data' | 'clear_demo_data' | 'generate_employee_task' | 'delete_employee_task' | 'remind_employee_task';
let automationLogColumnsCache: Set<string> | null = null;

const requestedMonth = (req: Request): string | undefined => {
  const raw = req.body?.month ?? req.query?.month;
  if (typeof raw !== 'string') return undefined;
  const month = raw.trim();
  return monthPattern.test(month) ? month : undefined;
};

const referenceDateForTargetMonth = (month?: string): Date => {
  if (!month) return new Date();
  const [yearText, monthText] = month.split('-');
  return new Date(Number(yearText), Number(monthText), 1);
};

const formatMonth = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

const currentAssessmentMonth = (now = new Date()): string => {
  // 每月 1-7 号默认处理上月绩效；8号以后看当月执行态。
  const date = new Date(now);
  if (date.getDate() <= 7) date.setMonth(date.getMonth() - 1);
  return formatMonth(date);
};

async function distinctPerformanceMonths(): Promise<string[]> {
  if (process.env.USE_MEMORY_DB === 'true') {
    const { memoryStore } = await import('../config/database');
    return Array.from(new Set(
      Array.from(memoryStore.performanceRecords.values())
        .map((record: any) => String(record.month || '').trim())
        .filter((month) => monthPattern.test(month))
    )).sort().reverse();
  }

  const rows = await query(`
    SELECT DISTINCT month
    FROM performance_records
    WHERE month IS NOT NULL AND month <> ''
    ORDER BY month DESC
  `);
  return rows.map((row: any) => String(row.month || '').trim()).filter((month: string) => monthPattern.test(month));
}

const booleanParam = (value: unknown): boolean => value === true || value === 'true';
const booleanBodyOrQueryParam = (req: Request, key: string): boolean => booleanParam(req.body?.[key]) || booleanParam(req.query?.[key]);

const requiredEmployeeTaskParams = (req: Request): { employeeId?: string; month?: string; error?: string } => {
  const employeeId = String(req.body?.employeeId || req.query?.employeeId || '').trim();
  const month = String(req.body?.month || req.query?.month || '').trim();
  if (!employeeId) return { error: '请选择员工' };
  if (!monthPattern.test(month)) return { error: '请选择正确月份（YYYY-MM）' };
  const monthRangeError = validateTaskCreationMonth(month, { skipInTest: true });
  if (monthRangeError) return { error: monthRangeError };
  return { employeeId, month };
};

const requiredEmployeeTaskBatchParams = (req: Request): { employeeIds?: string[]; month?: string; error?: string } => {
  const rawIds: unknown[] = Array.isArray(req.body?.employeeIds)
    ? req.body.employeeIds
    : Array.isArray(req.query?.employeeIds)
      ? req.query.employeeIds
      : typeof req.body?.employeeIds === 'string'
        ? req.body.employeeIds.split(',')
        : typeof req.query?.employeeIds === 'string'
          ? req.query.employeeIds.split(',')
          : req.body?.employeeId || req.query?.employeeId
            ? [req.body?.employeeId || req.query?.employeeId]
            : [];
  const employeeIds: string[] = Array.from(new Set<string>(
    rawIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
  ));
  const month = String(req.body?.month || req.query?.month || '').trim();
  if (employeeIds.length === 0) return { error: '请至少选择一名员工' };
  if (employeeIds.length > 200) return { error: '一次最多处理 200 名员工' };
  if (!monthPattern.test(month)) return { error: '请选择正确月份（YYYY-MM）' };
  const monthRangeError = validateTaskCreationMonth(month, { skipInTest: true });
  if (monthRangeError) return { error: monthRangeError };
  return { employeeIds, month };
};

async function getAutomationLogColumns(): Promise<Set<string>> {
  if (process.env.NODE_ENV === 'test') return new Set();
  if (automationLogColumnsCache) return automationLogColumnsCache;
  try {
    const rows = await query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'automation_logs'
    `);
    automationLogColumnsCache = new Set(rows.map((row: any) => String(row.column_name)));
  } catch (error) {
    logger.warn(`[Automation] 读取 automation_logs 表结构失败: ${error}`);
    automationLogColumnsCache = new Set();
  }
  return automationLogColumnsCache;
}

async function hasSuccessfulLogToday(jobType: string, month?: string): Promise<boolean> {
  const columns = await getAutomationLogColumns();
  const jobColumn = columns.has('job_type') ? 'job_type' : columns.has('task_type') ? 'task_type' : '';
  const dateColumn = ['executed_at', 'completed_at', 'created_at', 'started_at'].find((column) => columns.has(column));
  if (!jobColumn || !dateColumn) return false;

  const params: any[] = [jobType];
  const monthClause = month && columns.has('month') ? `AND month = $${params.push(month)}` : '';
  const rows = await query(`
    SELECT COUNT(*) AS count
    FROM automation_logs
    WHERE ${jobColumn} = $1
      ${monthClause}
      AND status = 'success'
      AND ${dateColumn}::date = CURRENT_DATE
  `, params);
  return Number(rows?.[0]?.count || 0) > 0;
}

async function writeAutomationLog(
  jobType: AutomationJobType,
  month: string | undefined,
  status: 'success' | 'failed' | 'skipped',
  details: Record<string, unknown>,
  durationMs: number,
) {
  const columns = await getAutomationLogColumns();
  if (columns.size === 0) return;

  const fieldNames: string[] = [];
  const values: any[] = [];
  const add = (column: string, value: any) => {
    if (!columns.has(column)) return;
    fieldNames.push(column);
    values.push(value);
  };

  const now = new Date();
  add('id', randomUUID());
  add('job_type', jobType);
  add('task_type', jobType);
  add('task_name', jobType);
  add('status', status);
  add('month', month);
  add('details', JSON.stringify(details));
  add('input_params', JSON.stringify({ month }));
  add('result_summary', JSON.stringify(details));
  add('duration_ms', durationMs);
  add('executed_at', now);
  add('started_at', now);
  add('completed_at', now);
  add('created_at', now);

  if (fieldNames.length === 0) return;
  const placeholders = fieldNames.map((_, index) => `$${index + 1}`).join(', ');
  try {
    await query(`INSERT INTO automation_logs (${fieldNames.join(', ')}) VALUES (${placeholders})`, values);
  } catch (error) {
    logger.warn(`[Automation] 写入自动化日志失败: ${error}`);
  }
}

async function writeBatchEmployeeTaskLog(
  jobType: AutomationJobType,
  month: string,
  status: 'success' | 'failed',
  details: Record<string, unknown>,
  durationMs: number,
) {
  await writeAutomationLog(jobType, month, status, {
    mode: 'batch',
    ...details,
  }, durationMs);
}

const parseLogDetails = (details: unknown): Record<string, any> => {
  if (!details) return {};
  if (typeof details === 'string') {
    try {
      const parsed = JSON.parse(details);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof details === 'object' ? details as Record<string, any> : {};
};

const recipientDetailKeys = [
  ['employeeReminders', 'recipientDetails'],
  ['managerReminders', 'recipientDetails'],
  ['combinedWecomReminders', 'recipientDetails'],
  ['departmentProgress', 'recipientDetails'],
] as const;

const notificationMatchesRecipient = (notification: any, month: string, taskType: string): boolean => {
  const text = `${notification.title || ''} ${notification.content || ''} ${notification.link || ''}`;
  if (month && !text.includes(month)) return false;
  if (taskType.includes('员工') || taskType.includes('总结')) {
    return text.includes('工作总结') || text.includes('/employee/summary');
  }
  if (taskType.includes('经理') || taskType.includes('评分') || taskType.includes('打分')) {
    return text.includes('评分') || text.includes('打分') || text.includes('/manager/dashboard');
  }
  return /绩效|工作总结|评分|打分|employee\/summary|manager\/dashboard/.test(text);
};

async function enrichReminderReadStatus(logs: any[]): Promise<any[]> {
  const userIds = Array.from(new Set(
    logs.flatMap((log) => {
      const details = parseLogDetails(log.details);
      return recipientDetailKeys.flatMap(([section, key]) => {
        const recipients = details?.[section]?.[key];
        return Array.isArray(recipients)
          ? recipients.map((recipient: any) => String(recipient.employeeId || '').trim()).filter(Boolean)
          : [];
      });
    }),
  ));
  if (userIds.length === 0) return logs;

  let notifications: any[] = [];
  try {
    await NotificationModel.ensureReadAtColumn();
    notifications = await query(`
      SELECT user_id, title, content, link, read, read_at, created_at
      FROM notifications
      WHERE user_id = ANY($1::text[])
        AND type IN ('reminder', 'deadline')
        AND created_at >= NOW() - ($2::int * INTERVAL '1 day')
      ORDER BY created_at DESC
    `, [userIds, 180]);
  } catch (error) {
    logger.warn(`[Automation] 读取催办已读状态失败: ${error}`);
    return logs;
  }

  const notificationsByUser = new Map<string, any[]>();
  for (const notification of notifications) {
    const userId = String(notification.user_id || notification.userId || '');
    if (!userId) continue;
    const list = notificationsByUser.get(userId) || [];
    list.push(notification);
    notificationsByUser.set(userId, list);
  }

  return logs.map((log) => {
    const taskType = String(log.task_type || log.job_type || '');
    if (taskType !== 'send_reminders') return log;

    const details = parseLogDetails(log.details);
    const month = String(log.month || details.month || '').trim();

    for (const [section, key] of recipientDetailKeys) {
      const recipients = details?.[section]?.[key];
      if (!Array.isArray(recipients)) continue;
      details[section][key] = recipients.map((recipient: any) => {
        const recipientId = String(recipient.employeeId || '').trim();
        const recipientTaskType = String(recipient.taskType || '');
        const matched = (notificationsByUser.get(recipientId) || [])
          .find((notification) => notificationMatchesRecipient(notification, month, recipientTaskType));
        if (!matched) {
          return {
            ...recipient,
            systemNotificationRead: null,
            systemNotificationReadStatus: '无站内通知',
          };
        }
        return {
          ...recipient,
          systemNotificationRead: matched.read === true,
          systemNotificationReadStatus: matched.read === true ? '已读' : '未读',
          systemNotificationReadAt: matched.read_at || null,
          systemNotificationCreatedAt: matched.created_at || null,
        };
      });
    }

    return { ...log, details };
  });
}

export const automationController = {
  /**
   * 获取自动化页面可选月份：兼容前端历史 /api/automation/months 调用。
   */
  getMonths: asyncHandler(async (_req: Request, res: Response) => {
    const current = currentAssessmentMonth();
    const previousDate = referenceDateForTargetMonth(current);
    previousDate.setMonth(previousDate.getMonth() - 1);
    const previous = formatMonth(previousDate);
    const nextDate = referenceDateForTargetMonth(current);
    nextDate.setMonth(nextDate.getMonth() + 1);
    const next = formatMonth(nextDate);
    const months = Array.from(new Set([current, previous, next, ...(await distinctPerformanceMonths())]))
      .filter((month) => monthPattern.test(month))
      .sort()
      .reverse();

    res.json({
      success: true,
      data: {
        months,
        currentAssessmentMonth: current,
        defaultMonth: current,
      },
      months,
    });
  }),

  /**
   * 手动触发月初任务生成（也可由 cron 自动触发）
   */
  generateMonthlyTasks: asyncHandler(async (req: Request, res: Response) => {
    const month = requestedMonth(req);
    const refDate = referenceDateForTargetMonth(month);
    const startedAt = Date.now();
    const result = await SchedulerService.generatePreviousMonthPerformanceTasks(refDate);
    await writeAutomationLog('generate_tasks', result.month, 'success', result, Date.now() - startedAt);

    res.json({
      success: true,
      message: `${result.month} 月度任务生成完成`,
      data: result
    });
  }),

  /**
   * 手动触发自动发布
   */
  autoPublish: asyncHandler(async (req: Request, res: Response) => {
    const month = requestedMonth(req);
    const refDate = referenceDateForTargetMonth(month);
    const forceDistribution = req.body?.forceDistribution === true;
    const forceReason = typeof req.body?.forceReason === 'string' ? req.body.forceReason.trim() : '';
    const startedAt = Date.now();
    const result = await SchedulerService.autoPublishPreviousMonth(refDate, {
      forceDistribution,
      forceReason,
      publishedBy: req.user?.userId,
    });
    await writeAutomationLog(
      'publish_results',
      result.month,
      result.published ? 'success' : 'skipped',
      result,
      Date.now() - startedAt,
    );

    res.json({
      success: result.published,
      message: result.reason,
      data: result
    });
  }),

  /**
   * 获取某月进度监控
   */
  getProgress: asyncHandler(async (req: Request, res: Response) => {
    const month = req.params.month as string;
    if (!month) {
      return res.status(400).json({ success: false, error: '缺少 month 参数' });
    }
    const result = await ProgressMonitorService.getMonthProgress(month);

    res.json({
      success: true,
      data: result
    });
  }),

  /**
   * 手动触发催办提醒检查
   */
  checkDeadlineReminders: asyncHandler(async (req: Request, res: Response) => {
    const month = requestedMonth(req);
    const force = booleanParam(req.query?.force) || booleanParam(req.body?.force);
    const allowDuplicateWecom = booleanParam(req.query?.allowDuplicateWecom) || booleanParam(req.body?.allowDuplicateWecom);
    if (!force && await hasSuccessfulLogToday('send_reminders', month)) {
      return res.json({
        success: true,
        skipped: true,
        message: `${month || '本期'} 今日已发送过催办；如确需重复补发，请选择强制补发。`
      });
    }

    const startedAt = Date.now();
    const result = await SchedulerService.dailyReminderWorkflow(force || Boolean(month), month, {
      allowDuplicateWecom,
      requestedBy: req.user?.userId,
    });
    await SchedulerService.checkOverdueTodos();

    res.json({
      success: true,
      message: month ? `${month} 催办检查完成` : '催办检查完成',
      data: result,
      durationMs: Date.now() - startedAt,
    });
  }),

  /**
   * HR/Admin 单独给某个员工生成指定月份绩效任务。
   */
  generateEmployeeTask: asyncHandler(async (req: Request, res: Response) => {
    const params = requiredEmployeeTaskParams(req);
    if (params.error || !params.employeeId || !params.month) {
      return res.status(400).json({ success: false, message: params.error || '参数错误' });
    }

    const startedAt = Date.now();
    try {
      const result = await SchedulerService.generatePerformanceTaskForEmployee(params.employeeId, params.month);
      await writeAutomationLog('generate_employee_task', params.month, 'success', {
        ...result,
        operatedBy: req.user?.userId,
      }, Date.now() - startedAt);
      return res.json({
        success: true,
        message: result.status === 'created'
          ? `已为 ${result.employeeName || params.employeeId} 生成 ${params.month} 绩效任务`
          : result.status === 'updated_assessor'
            ? `已按最新上级关系更新 ${result.employeeName || params.employeeId} 的考评人`
            : result.status === 'restored'
              ? `已将 ${result.employeeName || params.employeeId} 重新加入 ${params.month} 绩效考核`
              : `${result.employeeName || params.employeeId} 的 ${params.month} 绩效任务已存在`,
        data: result,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeAutomationLog('generate_employee_task', params.month, 'failed', {
        employeeId: params.employeeId,
        error: message,
        operatedBy: req.user?.userId,
      }, Date.now() - startedAt);
      return res.status(message.includes('已发布') ? 409 : 400).json({ success: false, message });
    }
  }),

  /**
   * HR/Admin 单独取消某个员工指定月份绩效任务。
   */
  deleteEmployeeTask: asyncHandler(async (req: Request, res: Response) => {
    const params = requiredEmployeeTaskParams(req);
    if (params.error || !params.employeeId || !params.month) {
      return res.status(400).json({ success: false, message: params.error || '参数错误' });
    }

    const startedAt = Date.now();
    try {
      const excludeFromAssessment = booleanBodyOrQueryParam(req, 'excludeFromAssessment');
      const result = await SchedulerService.deletePerformanceTaskForEmployee(params.employeeId, params.month, {
        excludeFromAssessment,
        operatedBy: req.user?.userId,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      });
      await writeAutomationLog('delete_employee_task', params.month, 'success', {
        ...result,
        operatedBy: req.user?.userId,
      }, Date.now() - startedAt);
      return res.json({
        success: true,
        message: result.recordCancelled
          ? `已取消 ${params.employeeId} 的 ${params.month} 绩效任务，并清理关联待办/通知${result.assessmentExcluded ? '；已加入考核排除名单' : ''}`
          : `${params.employeeId} 的 ${params.month} 绩效任务不存在或已取消${result.assessmentExcluded ? '；已加入考核排除名单' : ''}`,
        data: result,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeAutomationLog('delete_employee_task', params.month, 'failed', {
        employeeId: params.employeeId,
        error: message,
        operatedBy: req.user?.userId,
      }, Date.now() - startedAt);
      return res.status(message.includes('已发布') ? 409 : 400).json({ success: false, message });
    }
  }),

  /**
   * HR/Admin 重新给某个员工当前任务状态对应的人发送提醒。
   * draft 发给员工；submitted 发给考评人；已评分/完成不再催办。
   */
  remindEmployeeTask: asyncHandler(async (req: Request, res: Response) => {
    const params = requiredEmployeeTaskParams(req);
    if (params.error || !params.employeeId || !params.month) {
      return res.status(400).json({ success: false, message: params.error || '参数错误' });
    }

    const startedAt = Date.now();
    try {
      const result = await SchedulerService.remindPerformanceTaskForEmployee(params.employeeId, params.month);
      await writeAutomationLog('remind_employee_task', params.month, 'success', {
        ...result,
        operatedBy: req.user?.userId,
      }, Date.now() - startedAt);
      return res.json({
        success: true,
        message: result.taskType === '无需提醒'
          ? `${result.employeeName || params.employeeId} 的 ${params.month} 任务已流转完成，无需催办`
          : `已重新发送 ${result.employeeName || params.employeeId} 的 ${params.month} ${result.taskType}提醒`,
        data: result,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeAutomationLog('remind_employee_task', params.month, 'failed', {
        employeeId: params.employeeId,
        error: message,
        operatedBy: req.user?.userId,
      }, Date.now() - startedAt);
      return res.status(400).json({ success: false, message });
    }
  }),

  /**
   * HR/Admin 批量给勾选员工生成指定月份绩效任务。
   * 单人和多人共用 employeeIds；每个人独立处理并返回成功/失败明细。
   */
  batchGenerateEmployeeTasks: asyncHandler(async (req: Request, res: Response) => {
    const params = requiredEmployeeTaskBatchParams(req);
    if (params.error || !params.employeeIds || !params.month) {
      return res.status(400).json({ success: false, message: params.error || '参数错误' });
    }

    const startedAt = Date.now();
    const results = [];
    for (const employeeId of params.employeeIds) {
      try {
        const result = await SchedulerService.generatePerformanceTaskForEmployee(employeeId, params.month);
        results.push({
          employeeId,
          employeeName: result.employeeName,
          success: true,
          status: result.status,
          message: result.status === 'created'
            ? '已生成任务'
            : result.status === 'updated_assessor'
              ? '已更新考评人'
              : result.status === 'restored'
                ? '已重新加入本期考核'
                : '任务已存在',
          data: result,
        });
      } catch (error) {
        results.push({
          employeeId,
          success: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const successCount = results.filter((item) => item.success).length;
    const failedCount = results.length - successCount;
    await writeBatchEmployeeTaskLog('generate_employee_task', params.month, failedCount === results.length ? 'failed' : 'success', {
      operatedBy: req.user?.userId,
      total: results.length,
      successCount,
      failedCount,
      results,
    }, Date.now() - startedAt);

    return res.json({
      success: true,
      message: `批量生成完成：成功 ${successCount} 人，失败 ${failedCount} 人`,
      data: { total: results.length, successCount, failedCount, results },
    });
  }),

  /**
   * HR/Admin 批量取消勾选员工指定月份绩效任务。
   */
  batchDeleteEmployeeTasks: asyncHandler(async (req: Request, res: Response) => {
    const params = requiredEmployeeTaskBatchParams(req);
    if (params.error || !params.employeeIds || !params.month) {
      return res.status(400).json({ success: false, message: params.error || '参数错误' });
    }

    const excludeFromAssessment = booleanBodyOrQueryParam(req, 'excludeFromAssessment');
    const startedAt = Date.now();
    const results = [];
    for (const employeeId of params.employeeIds) {
      try {
        const result = await SchedulerService.deletePerformanceTaskForEmployee(employeeId, params.month, {
          excludeFromAssessment,
          operatedBy: req.user?.userId,
          reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        });
        results.push({
          employeeId,
          success: true,
          status: result.recordCancelled ? 'cancelled' : 'not_found',
          message: result.recordCancelled ? '已取消本期任务' : '任务不存在或已取消',
          data: result,
        });
      } catch (error) {
        results.push({
          employeeId,
          success: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const successCount = results.filter((item) => item.success).length;
    const failedCount = results.length - successCount;
    await writeBatchEmployeeTaskLog('delete_employee_task', params.month, failedCount === results.length ? 'failed' : 'success', {
      operatedBy: req.user?.userId,
      excludeFromAssessment,
      total: results.length,
      successCount,
      failedCount,
      results,
    }, Date.now() - startedAt);

    return res.json({
      success: true,
      message: `批量取消完成：成功 ${successCount} 人，失败 ${failedCount} 人`,
      data: { total: results.length, successCount, failedCount, results },
    });
  }),

  /**
   * HR/Admin 批量给勾选员工当前任务状态对应的人发送提醒。
   */
  batchRemindEmployeeTasks: asyncHandler(async (req: Request, res: Response) => {
    const params = requiredEmployeeTaskBatchParams(req);
    if (params.error || !params.employeeIds || !params.month) {
      return res.status(400).json({ success: false, message: params.error || '参数错误' });
    }

    const startedAt = Date.now();
    const results = [];
    for (const employeeId of params.employeeIds) {
      try {
        const result = await SchedulerService.remindPerformanceTaskForEmployee(employeeId, params.month);
        results.push({
          employeeId,
          employeeName: result.employeeName,
          success: true,
          taskType: result.taskType,
          message: result.taskType === '无需提醒' ? '任务已流转完成，无需催办' : `已发送${result.taskType}提醒`,
          data: result,
        });
      } catch (error) {
        results.push({
          employeeId,
          success: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const successCount = results.filter((item) => item.success).length;
    const failedCount = results.length - successCount;
    await writeBatchEmployeeTaskLog('remind_employee_task', params.month, failedCount === results.length ? 'failed' : 'success', {
      operatedBy: req.user?.userId,
      total: results.length,
      successCount,
      failedCount,
      results,
    }, Date.now() - startedAt);

    return res.json({
      success: true,
      message: `批量补发完成：成功 ${successCount} 人，失败 ${failedCount} 人`,
      data: { total: results.length, successCount, failedCount, results },
    });
  }),

  /**
   * 手动发布指定月份
   */
  publishMonth: asyncHandler(async (req: Request, res: Response) => {
    const month = req.body.month as string | undefined;
    const forceDistribution = req.body.forceDistribution === true;
    const forceReason = typeof req.body.forceReason === 'string' ? req.body.forceReason.trim() : '';
    if (!month) {
      return res.status(400).json({ success: false, error: '缺少 month 参数' });
    }

    const alreadyPublished = await AssessmentPublicationModel.isPublished(month);
    if (alreadyPublished) {
      return res.json({
        success: false,
        message: `${month} 已发布`
      });
    }

    const readiness = await validatePublicationReadiness(month);
    if (!readiness.ok) {
      const blockingViolations = readiness.violations.filter((violation) => violation.type !== 'forced_distribution');
      const forcedDistributionViolations = readiness.violations.filter((violation) => violation.type === 'forced_distribution');

      if (blockingViolations.length > 0 || forcedDistributionViolations.length === 0 || !forceDistribution) {
        return res.status(400).json({
          success: false,
          message: formatPublicationReadinessMessage(readiness),
          data: readiness
        });
      }

      if (forceReason.length < 10) {
        return res.status(400).json({
          success: false,
          message: '启用 2-7-1 豁免发布时，请填写不少于10个字的豁免原因',
          data: readiness
        });
      }
    }

    const publishedBy = (req as any).user?.userId || 'system';
    await AssessmentPublicationModel.publish(month, publishedBy, readiness.ok ? {} : {
      forceDistribution: true,
      forceReason,
      readinessSnapshot: readiness,
    });
    logger.info(`[Automation] ${month} 手动发布完成${!readiness.ok ? `（2-7-1豁免：${forceReason}）` : ''}`);

    res.json({
      success: true,
      message: readiness.ok ? `${month} 发布成功` : `${month} 发布成功（已记录2-7-1豁免原因）`,
      data: readiness.ok ? undefined : { forceDistribution: true, forceReason, readiness }
    });
  }),

  /**
   * 获取自动化执行日志（从 automation_logs 表）
   */
  getAutomationLogs: asyncHandler(async (req: Request, res: Response) => {
    const columns = await getAutomationLogColumns();
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const jobExpr = columns.has('job_type') && columns.has('task_type')
      ? 'COALESCE(job_type, task_type)'
      : columns.has('job_type')
        ? 'job_type'
        : 'task_type';
    const dateExpr = ['executed_at', 'completed_at', 'created_at', 'started_at'].find((column) => columns.has(column)) || 'created_at';

    const result = await query(`
      SELECT *, ${jobExpr} AS task_type, ${dateExpr} AS executed_at
      FROM automation_logs
      ORDER BY ${dateExpr} DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    const countResult = await query('SELECT COUNT(*) FROM automation_logs');
    const total = Number((countResult as any[])[0]?.count || 0);

    const enrichedLogs = await enrichReminderReadStatus(result);

    res.json({
      success: true,
      data: enrichedLogs,
      pagination: { page, limit, total }
    });
  }),

  recordReminderViewed: asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.userId || req.userId || '').trim();
    const month = String(req.body?.month || req.query?.month || '').trim();
    const rawScope = String(req.body?.scope || req.query?.scope || 'performance').trim();
    const scope = rawScope === 'employee_summary' || rawScope === 'manager_scoring'
      ? rawScope
      : 'performance';

    if (!userId) {
      res.status(401).json({ success: false, message: '未认证' });
      return;
    }
    if (!monthPattern.test(month)) {
      res.status(400).json({ success: false, message: '请选择正确月份（YYYY-MM）' });
      return;
    }

    const updatedCount = await NotificationModel.markPerformanceReminderViewed(userId, month, scope);
    res.json({
      success: true,
      data: { month, scope, updatedCount },
    });
  }),

  getDemoDataStatus: asyncHandler(async (_req: Request, res: Response) => {
    const result = await DemoDataService.getDemoDataStatus();
    res.json({
      success: true,
      data: result
    });
  }),

  generateDemoData: asyncHandler(async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const month = requestedMonth(req);
    const monthCount = Number(req.body?.monthCount || req.query?.monthCount || 3);
    const result = await DemoDataService.generatePerformanceDemoData({
      endMonth: month,
      monthCount,
    });
    await writeAutomationLog('generate_demo_data', result.months[result.months.length - 1], 'success', result as any, Date.now() - startedAt);

    res.json({
      success: true,
      message: `已生成 ${result.createdCount} 条演示绩效数据`,
      data: result
    });
  }),

  clearDemoData: asyncHandler(async (_req: Request, res: Response) => {
    const startedAt = Date.now();
    const result = await DemoDataService.clearDemoData();
    await writeAutomationLog('clear_demo_data', undefined, 'success', result as any, Date.now() - startedAt);

    res.json({
      success: true,
      message: `已清除 ${result.totalDeleted} 条演示数据`,
      data: result
    });
  })

};
