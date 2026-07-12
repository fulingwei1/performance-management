import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { ArrowRight, BarChart3, CircleCheckBig, CircleOff, FileText, Trophy, WalletCards } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { usePerformanceStore } from '@/stores/performanceStore';
import { useTaskStore } from '@/stores/taskStore';
import { useHRStore } from '@/stores/hrStore';
import { TaskList } from '@/components/tasks/TaskList';
import { format } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import { getDefaultAssessmentMonth } from '@/lib/assessmentMonth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { TodoSection } from '@/components/dashboard/TodoSection';
import { employeeApi, salaryIntegrationApi, todoApi } from '@/services/api';
import { MyScores } from './MyScores';
import { AssessmentFlowSteps, FlowHero } from '@/components/flow/AssessmentFlow';
import { Button } from '@/components/ui/button';

interface ParticipationInfo {
  employeeId: string;
  name: string;
  role: string;
  department: string;
  subDepartment?: string;
  unitKey: string;
  participating: boolean;
}

interface PayslipPayload {
  period: string;
  period_label: string;
  available: boolean;
  reason?: string;
  payroll_record?: Record<string, unknown> | null;
  calculation_breakdown_rows?: Array<{
    group: string;
    item: string;
    basis?: string;
    formula?: string;
    value?: unknown;
  }>;
  hr_reward_records?: HRRewardRecord[];
}

interface HRRewardRecord {
  id: number | string;
  occurrence_date?: string;
  mechanism?: string;
  type?: string;
  reason?: string;
  result?: string;
}

const formatPayslipValue = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
  return String(value);
};

export function EmployeeDashboard() {
  const { user } = useAuthStore();
  const { records, fetchMyRecords } = usePerformanceStore();
  const { generateMonthlyTasks, fetchEmployeeTasks } = useTaskStore();
  const { employeesList, fetchEmployees } = useHRStore();
  const [participation, setParticipation] = useState<ParticipationInfo | null>(null);
  const [payslip, setPayslip] = useState<PayslipPayload | null>(null);
  const [payslipLoading, setPayslipLoading] = useState(false);
  const [payslipError, setPayslipError] = useState('');

  useEffect(() => {
    if (user) {
      fetchMyRecords(user.id);
      fetchEmployees();
      employeeApi.getAssessmentParticipation()
        .then((response) => {
          if (response.success) {
            setParticipation(response.data?.self || null);
          }
        })
        .catch((error) => {
          console.error('获取参与考核状态失败:', error);
        });
    }
  }, [user, fetchMyRecords, fetchEmployees]);

  // 在获取到 records 和 employeesList 后再生成任务
  useEffect(() => {
    if (user && records.length > 0 && employeesList.length > 0) {
      generateMonthlyTasks(undefined, records);
    }
  }, [user, records, employeesList, generateMonthlyTasks]);

  // 获取当前月份的任务
  const currentMonth = getDefaultAssessmentMonth();
  const myTasks = user ? fetchEmployeeTasks(user.id, currentMonth) : [];
  const currentRecord = records.find((record) => record.month === currentMonth);
  const hasGeneratedTask = Boolean(currentRecord);
  const hasSubmittedSummary = Boolean(currentRecord && currentRecord.status !== 'draft');
  const hasScore = Boolean(currentRecord && Number(currentRecord.totalScore || 0) > 0 && ['completed', 'scored'].includes(currentRecord.status));
  const participationLabel = participation?.participating ? '参与本期绩效考核' : '当前不参与本期绩效考核';
  const summaryLabel = !hasGeneratedTask
    ? '绩效任务未生成'
    : hasSubmittedSummary
      ? '已提交总结/计划'
      : '待填写总结/计划';
  const scoreLabel = hasScore ? `已评分 ${Number(currentRecord?.totalScore || 0).toFixed(2)}` : '等待直属上级评分';
  const nextAction = !participation?.participating
    ? '当前无需操作'
    : !hasGeneratedTask
      ? '等待 HR 生成任务'
      : !hasSubmittedSummary
        ? '填写总结和计划'
        : hasScore
          ? '查看绩效结果'
          : '等待直属上级评分';
  const flowSteps = [
    {
      title: participation?.participating ? '确认参与' : '确认范围',
      description: participation?.participating ? '你已纳入本期绩效考核。' : '当前无需填写绩效总结。',
      status: participation?.participating ? 'done' as const : 'waiting' as const,
    },
    {
      title: hasSubmittedSummary ? '总结已提交' : '填写总结/计划',
      description: !hasGeneratedTask ? 'HR 生成任务后才会开放填写。' : hasSubmittedSummary ? '已提交，等待上级评分。' : '填写工作总结、下月计划和建议。',
      status: hasSubmittedSummary ? 'done' as const : hasGeneratedTask ? 'active' as const : 'waiting' as const,
    },
    {
      title: hasScore ? '结果已形成' : '直属上级评分',
      description: hasScore ? '正式发布后进入历史和季度汇总。' : '员工提交后由直属上级/考评人评分。',
      status: hasScore ? 'done' as const : hasSubmittedSummary ? 'active' as const : 'waiting' as const,
    },
  ];

  useEffect(() => {
    if (!user) return;
    setPayslipLoading(true);
    setPayslipError('');
    salaryIntegrationApi.getMyPayslip(currentMonth)
      .then((response) => {
        if (response.success) {
          setPayslip(response.data || null);
        } else {
          setPayslip(null);
          setPayslipError(response.message || '工资条暂不可查');
        }
      })
      .catch((error) => {
        setPayslip(null);
        setPayslipError(error?.message || '工资条暂不可查');
      })
      .finally(() => setPayslipLoading(false));
  }, [user, currentMonth]);

  const payrollRecord = payslip?.payroll_record || {};
  const payrollSummaryFields = [
    '税前工资',
    '实发工资',
    '绩效工资',
    '绩效系数',
    '绩效结果状态',
  ].filter((field) => Object.prototype.hasOwnProperty.call(payrollRecord, field));
  const calculationRows = (payslip?.calculation_breakdown_rows || []).slice(0, 6);
  const starRecords = records
    .filter((record) => record.monthlyStarRecommended)
    .sort((a, b) => b.month.localeCompare(a.month));
  const hrRewardRecords = (payslip?.hr_reward_records || []).slice(0, 3);
  const hasRewardRecords = starRecords.length > 0 || hrRewardRecords.length > 0;

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: { staggerChildren: 0.1 }
    }
  };
  
  const itemVariants = {
    hidden: { opacity: 0, y: 20 },
    visible: { opacity: 1, y: 0 }
  };
  
  return (
    <motion.div
      variants={containerVariants}
      initial="hidden"
      animate="visible"
      className="space-y-6"
    >
      <motion.div variants={itemVariants}>
        <FlowHero
          eyebrow={format(new Date(), 'yyyy年MM月dd日 EEEE', { locale: zhCN })}
          title={`欢迎回来，${user?.name}`}
          description={`当前考核月：${currentMonth}。这里会优先告诉你现在要做什么，完成后再看历史得分和季度汇总。`}
          action={
            hasGeneratedTask && !hasSubmittedSummary ? (
              <Button asChild className="rounded-full px-5">
                <Link to={`/employee/summary?month=${currentMonth}`}>
                  去填写 <ArrowRight className="ml-2 h-4 w-4" />
                </Link>
              </Button>
            ) : (
              <div className="rounded-full bg-white px-4 py-2 text-sm font-medium text-gray-700 shadow-sm">
                {nextAction}
              </div>
            )
          }
        >
          <AssessmentFlowSteps steps={flowSteps} compact />
        </FlowHero>
      </motion.div>

      <motion.div variants={itemVariants}>
        <Card className="border border-gray-200">
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">本月绩效进度</CardTitle>
            <CardDescription>
              先确认是否参与，再填写总结和计划；直属上级评分后，结果会进入历史绩效和季度汇总。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className={`rounded-lg border p-3 ${participation?.participating ? 'bg-green-50 border-green-100' : 'bg-gray-50 border-gray-100'}`}>
                <div className="flex items-center gap-2">
                  {participation?.participating ? (
                    <CircleCheckBig className="h-5 w-5 text-green-600" />
                  ) : (
                    <CircleOff className="h-5 w-5 text-gray-400" />
                  )}
                  <p className="font-semibold text-gray-900">{participationLabel}</p>
                </div>
                <p className="mt-2 text-xs text-gray-500">
                  归属：{participation?.unitKey || `${user?.department || ''}${user?.subDepartment ? ` / ${user.subDepartment}` : ''}` || '—'}
                </p>
              </div>

              {hasGeneratedTask ? (
                <Link
                  to={`/employee/summary?month=${currentMonth}`}
                  className={`rounded-lg border p-3 transition hover:shadow-sm ${hasSubmittedSummary ? 'bg-blue-50 border-blue-100' : 'bg-amber-50 border-amber-100'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className={`h-5 w-5 ${hasSubmittedSummary ? 'text-blue-600' : 'text-amber-600'}`} />
                      <p className="font-semibold text-gray-900">{summaryLabel}</p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-gray-400" />
                  </div>
                  <p className="mt-2 text-xs text-gray-500">可填写问题标签和合理化建议；半年调查期间会在表单后方显示满意度调查。</p>
                </Link>
              ) : (
                <div className="rounded-lg border border-gray-100 bg-gray-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText className="h-5 w-5 text-gray-400" />
                    <p className="font-semibold text-gray-900">{summaryLabel}</p>
                  </div>
                </div>
                  <p className="mt-2 text-xs text-gray-500">HR 生成本期绩效任务后，才需要填写总结和计划。</p>
                </div>
              )}

              <div className={`rounded-lg border p-3 ${hasScore ? 'bg-purple-50 border-purple-100' : 'bg-gray-50 border-gray-100'}`}>
                <div className="flex items-center gap-2">
                  <Trophy className={`h-5 w-5 ${hasScore ? 'text-purple-600' : 'text-gray-400'}`} />
                  <p className="font-semibold text-gray-900">{scoreLabel}</p>
                </div>
                <p className="mt-2 text-xs text-gray-500">1.00 为基准绩效系数，结果正式发布后用于季度汇总。</p>
              </div>
            </div>
            {!participation?.participating && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700">
                如果你业务上应参与考核，请联系 HR 在“考核配置”里确认本部门是否已纳入。
              </p>
            )}
          </CardContent>
        </Card>
      </motion.div>

      <motion.div variants={itemVariants}>
        {myTasks.length > 0 ? (
          <TaskList tasks={myTasks} title="本月待办任务" />
        ) : (
          <TodoSection role="employee" fetchSummary={todoApi.getSummary} />
        )}
      </motion.div>

      <motion.div variants={itemVariants} className="space-y-4">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-blue-600" />
          <div>
            <h2 className="text-xl font-semibold text-gray-900">我的绩效</h2>
            <p className="text-sm text-gray-500 mt-1">在工作台里按月查看绩效得分和季度汇总。</p>
          </div>
        </div>
        <MyScores embedded />
      </motion.div>

      <motion.div variants={itemVariants}>
        <Card className="border border-gray-200">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <WalletCards className="h-5 w-5 text-emerald-600" />
              工资条与核算明细
            </CardTitle>
            <CardDescription>
              已发布工资会在这里展示；数据来自薪资系统正式核算结果。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {payslipLoading ? (
              <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">正在读取工资条...</div>
            ) : payslipError ? (
              <div className="rounded-lg border border-amber-100 bg-amber-50 p-4 text-sm text-amber-700">{payslipError}</div>
            ) : !payslip?.available ? (
              <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">
                {payslip?.period_label || currentMonth} 暂无已发布工资条。
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
                  {payrollSummaryFields.map((field) => (
                    <div key={field} className="rounded-lg border border-gray-100 bg-white p-3">
                      <p className="text-xs text-gray-500">{field}</p>
                      <p className="mt-1 break-words text-base font-semibold text-gray-900">
                        {formatPayslipValue(payrollRecord[field])}
                      </p>
                    </div>
                  ))}
                </div>
                {payrollRecord['绩效提醒说明'] && (
                  <div className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-700">
                    {formatPayslipValue(payrollRecord['绩效提醒说明'])}
                  </div>
                )}
                <div className="flex justify-end">
                  <Button asChild variant="outline" className="rounded-full">
                    <Link to="/employee/payroll">
                      查看完整工资条 <ArrowRight className="ml-2 h-4 w-4" />
                    </Link>
                  </Button>
                </div>
                {calculationRows.length > 0 && (
                  <div className="overflow-hidden rounded-lg border border-gray-100">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-gray-50 text-xs text-gray-500">
                        <tr>
                          <th className="px-3 py-2">模块</th>
                          <th className="px-3 py-2">项目</th>
                          <th className="px-3 py-2">结果</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {calculationRows.map((row, index) => (
                          <tr key={`${row.group}-${row.item}-${index}`}>
                            <td className="px-3 py-2 text-gray-500">{row.group}</td>
                            <td className="px-3 py-2 text-gray-900">{row.item}</td>
                            <td className="px-3 py-2 font-medium text-gray-900">{formatPayslipValue(row.value)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </motion.div>

      <motion.div variants={itemVariants}>
        <Card className="border border-gray-200">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Trophy className="h-5 w-5 text-purple-600" />
              奖励记录
            </CardTitle>
            <CardDescription>合并展示绩效系统每月之星和人事档案奖惩记录；每月之星不进入工资现金发放。</CardDescription>
          </CardHeader>
          <CardContent>
            {hasRewardRecords ? (
              <div className="divide-y rounded-lg border border-gray-100 bg-white">
                {starRecords.slice(0, 3).map((record) => (
                  <div key={record.id} className="flex flex-col gap-2 p-4 md:flex-row md:items-start md:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-gray-900">{record.month}</span>
                        <span className="rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-700">
                          {record.monthlyStarCategory || '每月之星'}
                        </span>
                      </div>
                      <p className="mt-2 line-clamp-2 text-sm text-gray-600">{record.monthlyStarReason || '已获得每月之星推荐。'}</p>
                    </div>
                    <span className="w-fit rounded-full border border-gray-200 px-2 py-0.5 text-xs text-gray-500">线下礼品卡</span>
                  </div>
                ))}
                {hrRewardRecords.map((record) => (
                  <div key={`hr-${record.id}`} className="flex flex-col gap-2 p-4 md:flex-row md:items-start md:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-gray-900">{record.occurrence_date || '未记录日期'}</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${String(record.type || '').includes('惩') ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
                          {record.type || '奖惩记录'}
                        </span>
                        <span className="rounded-full border border-gray-200 px-2 py-0.5 text-xs text-gray-500">人事档案</span>
                      </div>
                      <p className="mt-2 line-clamp-2 text-sm text-gray-600">{record.reason || record.result || '人事档案记录。'}</p>
                    </div>
                    {record.mechanism && <span className="w-fit rounded-full border border-gray-200 px-2 py-0.5 text-xs text-gray-500">{record.mechanism}</span>}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">暂无奖励记录。</div>
            )}
          </CardContent>
        </Card>
      </motion.div>
    </motion.div>
  );
}
