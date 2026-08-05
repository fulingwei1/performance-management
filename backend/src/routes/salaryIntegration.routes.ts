import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import { salaryIntegrationController } from '../controllers/salaryIntegration.controller';

const router = Router();

// 全部需要认证
router.use(authenticate);

// GET /api/integrations/salary/my-payslip — 员工统一入口查看自己的工资条
router.get('/my-payslip', salaryIntegrationController.getMyPayslip);

// POST /api/integrations/salary/my-payslip/dispute — 员工统一入口提交工资异议
router.post('/my-payslip/dispute', salaryIntegrationController.submitMyPayslipDispute);

// GET /api/integrations/salary/payroll-disputes — 后台查看工资异议
router.get('/payroll-disputes', salaryIntegrationController.listPayrollDisputes);

// POST /api/integrations/salary/payroll-disputes/:id/resolve — HR/Admin/GM 标记已处理
router.post('/payroll-disputes/:id/resolve', salaryIntegrationController.resolvePayrollDispute);

// GET /api/integrations/salary/payroll-review — HR/Admin/GM 查看工资核对工作台
router.get('/payroll-review', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.getPayrollReviewWorkbench);

// POST /api/integrations/salary/payroll-review/attendance-confirm — 确认考勤/餐补/加班核算
router.post('/payroll-review/attendance-confirm', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.confirmPayrollAttendance);

// POST /api/integrations/salary/payroll-review/deadline — 设置员工工资核对截止时间
router.post('/payroll-review/deadline', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.setPayrollReviewDeadline);

// POST /api/integrations/salary/payroll-review/final-lock — 工资核对完成后定稿锁定
router.post('/payroll-review/final-lock', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.lockPayrollReviewFinal);

// POST /api/integrations/salary/payroll-review/final-release-check — 最终发放前校验
router.post('/payroll-review/final-release-check', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.checkPayrollFinalRelease);

// POST /api/integrations/salary/payroll-review/send-reminders — 手动发送员工工资核对提醒
router.post('/payroll-review/send-reminders', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.sendPayrollReviewReminders);

// GET /api/integrations/salary/status — 连接配置状态（不暴露密钥）
router.get('/status', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.getStatus);

// GET /api/integrations/salary/quarterly-coefficients — 预览季度绩效系数
router.get('/quarterly-coefficients', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.previewQuarterlyCoefficients);

// GET /api/integrations/salary/quarterly-coefficients/export — 导出季度绩效系数 Excel
router.get('/quarterly-coefficients/export', requireRole('hr', 'admin', 'gm'), salaryIntegrationController.exportQuarterlyCoefficients);

// POST /api/salary-integration/push — 按月/按季度推送绩效
router.post('/push', requireRole('hr', 'admin'), salaryIntegrationController.pushByPeriod);

// POST /api/salary-integration/push-quarterly — 推送季度绩效
router.post('/push-quarterly', requireRole('hr', 'admin'), salaryIntegrationController.pushQuarterly);

// POST /api/salary-integration/push-monthly — 推送月度绩效
router.post('/push-monthly', requireRole('hr', 'admin'), salaryIntegrationController.pushMonthly);

export default router;
