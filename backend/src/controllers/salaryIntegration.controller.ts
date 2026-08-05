import { Request, Response } from 'express';
import { asyncHandler } from '../middleware/errorHandler';
import { SalaryIntegrationService } from '../services/salaryIntegration.service';
import { EmployeeModel } from '../models/employee.model';

export const salaryIntegrationController = {
  /**
   * GET /api/integrations/salary/my-payslip?period=YYYY-MM
   * 员工从绩效系统统一入口查看已发布工资条，不暴露薪资系统第二登录页。
   */
  getMyPayslip: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const employee = await EmployeeModel.findById(req.user.userId);
    if (!employee) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }

    const period = String(req.query.period || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }

    const result = await SalaryIntegrationService.getEmployeePayslip(
      { id: employee.id, name: employee.name },
      period,
    );
    res.status(result.success === false ? 502 : 200).json(result);
  }),

  /**
   * POST /api/integrations/salary/my-payslip/dispute
   * 员工从绩效系统统一入口提交工资异议，按当前登录员工落到薪资系统。
   */
  submitMyPayslipDispute: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const employee = await EmployeeModel.findById(req.user.userId);
    if (!employee) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }

    const period = String(req.body?.period || '').trim();
    const reason = String(req.body?.reason || req.body?.dispute_reason || '').trim();
    const contactHint = String(req.body?.contactHint || req.body?.contact_hint || '').trim();

    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }
    if (!reason) {
      return res.status(400).json({ success: false, message: '请填写工资异议内容' });
    }
    if (reason.length > 1000) {
      return res.status(400).json({ success: false, message: '工资异议内容不能超过 1000 字' });
    }
    if (contactHint.length > 255) {
      return res.status(400).json({ success: false, message: '联系方式/补充说明不能超过 255 字' });
    }

    const result = await SalaryIntegrationService.submitEmployeePayslipDispute(
      { id: employee.id, name: employee.name },
      { period, reason, contactHint },
    );
    res.status(result.success === false ? 502 : 200).json(result);
  }),

  /**
   * GET /api/integrations/salary/payroll-disputes
   * 后台查看工资异议：HR/Admin/GM 全量；部门负责人只看自己/下属/相关部门。
   */
  listPayrollDisputes: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }

    const role = String(viewer.role || req.user.role || '').trim();
    const privileged = ['hr', 'admin', 'gm'].includes(role);
    const team = privileged ? [] : await EmployeeModel.findTeamForManager(viewer.id);
    if (!privileged && team.length === 0) {
      return res.status(403).json({ success: false, message: '当前账号没有工资异议后台查看权限' });
    }

    const period = String(req.query.period || '').trim();
    const status = String(req.query.status || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }
    if (status && !['open', 'resolved', 'all'].includes(status)) {
      return res.status(400).json({ success: false, message: 'status 只能是 open/resolved/all' });
    }

    const result = await SalaryIntegrationService.listPayrollDisputes({
      id: viewer.id,
      name: viewer.name,
      role,
      department: viewer.department,
      subDepartment: viewer.subDepartment,
      scopedEmployeeNames: team.map((employee) => employee.name).filter(Boolean),
    }, {
      period,
      status: status === 'all' ? '' : status,
    });
    res.status(result.success === false ? 502 : 200).json(result);
  }),

  /**
   * POST /api/integrations/salary/payroll-disputes/:id/resolve
   * HR/Admin/GM 标记工资异议已处理。
   */
  resolvePayrollDispute: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以标记异议已处理' });
    }

    const disputeId = Number(req.params.id);
    const resolutionNote = String(req.body?.resolutionNote || req.body?.resolution_note || '').trim();
    if (!Number.isInteger(disputeId) || disputeId <= 0) {
      return res.status(400).json({ success: false, message: '工资异议 ID 无效' });
    }
    if (!resolutionNote) {
      return res.status(400).json({ success: false, message: '请填写处理说明' });
    }
    if (resolutionNote.length > 500) {
      return res.status(400).json({ success: false, message: '处理说明不能超过 500 字' });
    }

    const result = await SalaryIntegrationService.resolvePayrollDispute({
      id: viewer.id,
      name: viewer.name,
      role,
    }, disputeId, resolutionNote);
    res.status(result.success === false ? 502 : 200).json(result);
  }),

  /**
   * GET /api/integrations/salary/payroll-review?period=YYYY-MM
   * HR/Admin/GM 查看工资核对流程状态。
   */
  getPayrollReviewWorkbench: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以查看工资核对工作台' });
    }

    const period = String(req.query.period || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }

    const result = await SalaryIntegrationService.getPayrollReviewWorkbench({
      id: viewer.id,
      name: viewer.name,
      role,
    }, { period });
    res.status(result.success === false ? 502 : 200).json(result);
  }),

  /**
   * POST /api/integrations/salary/payroll-review/attendance-confirm
   * HR/Admin/GM 记录旷敏/HR 已确认考勤、餐补、加班核算。
   */
  confirmPayrollAttendance: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以确认工资核对节点' });
    }

    const period = String(req.body?.period || '').trim();
    const note = String(req.body?.note || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }
    if (note.length > 500) {
      return res.status(400).json({ success: false, message: '确认说明不能超过 500 字' });
    }

    const result = await SalaryIntegrationService.confirmPayrollAttendance({
      id: viewer.id,
      name: viewer.name,
      role,
    }, { period, note });
    res.status(200).json(result);
  }),

  /**
   * POST /api/integrations/salary/payroll-review/deadline
   * HR/Admin/GM 设置员工工资核对截止时间。
   */
  setPayrollReviewDeadline: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以设置工资核对截止时间' });
    }

    const period = String(req.body?.period || '').trim();
    const deadline = String(req.body?.deadline || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }
    if (!deadline) {
      return res.status(400).json({ success: false, message: '请提供截止时间' });
    }

    const result = await SalaryIntegrationService.setPayrollReviewDeadline({
      id: viewer.id,
      name: viewer.name,
      role,
    }, { period, deadline });
    res.status(200).json(result);
  }),

  /**
   * POST /api/integrations/salary/payroll-review/final-lock
   * HR/Admin/GM 在工资核对完成后执行定稿锁定。
   */
  lockPayrollReviewFinal: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以定稿锁定工资核对' });
    }

    const period = String(req.body?.period || '').trim();
    const note = String(req.body?.note || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }
    if (note.length > 500) {
      return res.status(400).json({ success: false, message: '锁定说明不能超过 500 字' });
    }

    const result = await SalaryIntegrationService.lockPayrollReviewFinal({
      id: viewer.id,
      name: viewer.name,
      role,
    }, { period, note });
    res.status(result.success === false ? 400 : 200).json(result);
  }),

  /**
   * POST /api/integrations/salary/payroll-review/final-release-check
   * HR/Admin/GM 执行最终发放前校验。
   */
  checkPayrollFinalRelease: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以执行最终发放校验' });
    }

    const period = String(req.body?.period || '').trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }

    const result = await SalaryIntegrationService.checkPayrollFinalRelease({
      id: viewer.id,
      name: viewer.name,
      role,
    }, { period });
    res.status(result.success === false ? 400 : 200).json(result);
  }),

  /**
   * POST /api/integrations/salary/payroll-review/send-reminders
   * HR/Admin/GM 手动触发企业微信发送员工工资核对提醒。
   */
  sendPayrollReviewReminders: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const viewer = await EmployeeModel.findById(req.user.userId);
    if (!viewer) {
      return res.status(404).json({ success: false, message: '员工不存在' });
    }
    const role = String(viewer.role || req.user.role || '').trim();
    if (!['hr', 'admin', 'gm'].includes(role)) {
      return res.status(403).json({ success: false, message: '只有 HR/Admin/GM 可以发送工资核对提醒' });
    }

    const period = String(req.body?.period || '').trim();
    const resend = req.body?.resend === true;
    const resendMode = String(req.body?.resendMode || req.body?.resend_mode || (resend ? 'all' : 'unsent')).trim();
    if (period && !/^\d{4}-\d{2}$/.test(period)) {
      return res.status(400).json({ success: false, message: 'period 格式应为 YYYY-MM' });
    }
    if (!['unsent', 'failed', 'unviewed', 'all'].includes(resendMode)) {
      return res.status(400).json({ success: false, message: 'resendMode 只能是 unsent/failed/unviewed/all' });
    }

    const result = await SalaryIntegrationService.sendPayrollReviewReminders({
      id: viewer.id,
      name: viewer.name,
      role,
    }, { period, resend, resendMode: resendMode as 'unsent' | 'failed' | 'unviewed' | 'all' });
    res.status(200).json(result);
  }),

  /**
   * GET /api/integrations/salary/status
   * 只返回连接配置状态，不暴露 token。
   */
  getStatus: asyncHandler(async (_req: Request, res: Response) => {
    const baseUrl = (process.env.SALARY_SYSTEM_BASE_URL || process.env.SALARY_API_URL || '').trim();
    const hasToken = Boolean((process.env.SALARY_SYSTEM_PUSH_TOKEN || '').trim());

    res.json({
      success: true,
      data: {
        configured: Boolean(baseUrl && hasToken),
        hasBaseUrl: Boolean(baseUrl),
        hasPushToken: hasToken,
        baseUrl: baseUrl ? baseUrl.replace(/\/\/.*@/, '//***@') : '',
        pushRequiresAdminConfirmation: true,
        supportedPeriods: ['monthly', 'quarterly']
      }
    });
  }),

  /**
   * GET /api/integrations/salary/quarterly-coefficients?year=2026&quarter=2
   * 预览季度绩效系数，不写入薪资系统。
   */
  previewQuarterlyCoefficients: asyncHandler(async (req: Request, res: Response) => {
    const year = Number(req.query.year);
    const quarter = Number(req.query.quarter);
    if (!year || !quarter || quarter < 1 || quarter > 4) {
      return res.status(400).json({ success: false, message: '请提供有效的 year 和 quarter (1-4)' });
    }

    const dataset = await SalaryIntegrationService.buildQuarterlyCoefficientDataset(year, quarter);
    res.json({
      success: true,
      data: dataset,
    });
  }),

  /**
   * GET /api/integrations/salary/quarterly-coefficients/export?year=2026&quarter=2
   * 导出季度绩效系数 Excel，供薪资核算留档或手动导入。
   */
  exportQuarterlyCoefficients: asyncHandler(async (req: Request, res: Response) => {
    const year = Number(req.query.year);
    const quarter = Number(req.query.quarter);
    if (!year || !quarter || quarter < 1 || quarter > 4) {
      return res.status(400).json({ success: false, message: '请提供有效的 year 和 quarter (1-4)' });
    }

    const buffer = await SalaryIntegrationService.exportQuarterlyCoefficientWorkbook(year, quarter);
    const filename = encodeURIComponent(`季度绩效系数_${year}-Q${quarter}.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    res.send(buffer);
  }),

  /**
   * POST /api/salary-integration/push
   * 管理员选择按月或按季度推送绩效到薪资系统
   */
  pushByPeriod: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const { periodType, year, month, quarter } = req.body;
    if (periodType !== 'monthly' && periodType !== 'quarterly') {
      return res.status(400).json({ success: false, message: '请选择按月或按季度推送' });
    }
    if (!year) {
      return res.status(400).json({ success: false, message: '请提供有效的年份' });
    }

    const result = await SalaryIntegrationService.pushResults({
      periodType,
      year: Number(year),
      month: month ? Number(month) : undefined,
      quarter: quarter ? Number(quarter) : undefined,
      confirmedByAdmin: req.body.confirmedByAdmin === true,
      confirmedBy: req.user.userId,
    });
    res.status(result.requiresConfirmation ? 409 : 200).json(result);
  }),

  /**
   * POST /api/salary-integration/push-quarterly
   * 推送季度绩效到薪资系统
   */
  pushQuarterly: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const { year, quarter } = req.body;
    if (!year || !quarter || quarter < 1 || quarter > 4) {
      return res.status(400).json({ success: false, message: '请提供有效的 year 和 quarter (1-4)' });
    }

    const result = await SalaryIntegrationService.pushQuarterlyResults(Number(year), Number(quarter), {
      confirmedByAdmin: req.body.confirmedByAdmin === true,
      confirmedBy: req.user.userId,
    });
    res.status(result.requiresConfirmation ? 409 : 200).json(result);
  }),

  /**
   * POST /api/salary-integration/push-monthly
   * 推送月度绩效到薪资系统
   */
  pushMonthly: asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }

    const { year, month } = req.body;
    if (!year || !month || month < 1 || month > 12) {
      return res.status(400).json({ success: false, message: '请提供有效的 year 和 month (1-12)' });
    }

    const result = await SalaryIntegrationService.pushMonthlyResults(Number(year), Number(month), {
      confirmedByAdmin: req.body.confirmedByAdmin === true,
      confirmedBy: req.user.userId,
    });
    res.status(result.requiresConfirmation ? 409 : 200).json(result);
  })
};
