import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CalendarDays, Gift, WalletCards } from 'lucide-react';
import { salaryIntegrationApi } from '@/services/api';
import { usePerformanceStore } from '@/stores/performanceStore';
import { useAuthStore } from '@/stores/authStore';
import { getDefaultAssessmentMonth } from '@/lib/assessmentMonth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

interface PayslipPayload {
  period: string;
  period_label: string;
  available: boolean;
  reason?: string;
  payroll_record?: Record<string, unknown> | null;
  attendance_record?: Record<string, unknown> | null;
  calculation_breakdown_rows?: Array<{
    group: string;
    item: string;
    basis?: string;
    formula?: string;
    value?: unknown;
  }>;
  department_rule_rows?: Array<Record<string, unknown>>;
  special_adjustment_rows?: Array<Record<string, unknown>>;
  hr_reward_records?: HRRewardRecord[];
  review_status?: PayrollReviewStatus;
}

interface HRRewardRecord {
  id: number | string;
  occurrence_date?: string;
  employee_name?: string;
  department?: string;
  mechanism?: string;
  type?: string;
  reason?: string;
  result?: string;
  approval_record?: string;
  is_announced?: boolean | number | string;
}

interface PayrollReviewStatus {
  status: 'confirmed' | 'disputed' | 'resolved' | string;
  label?: string;
  hint?: string;
  latest_dispute?: {
    dispute_reason?: string;
    contact_hint?: string;
    created_at?: string;
    is_resolved?: boolean;
    resolution_note?: string;
  } | null;
}

const moneyFields = new Set(['基本工资', '岗位工资', '保密工资', '技能工资', '年功工资', '绩效工资', '小计', '加班', '补发合计', '提成和奖金', '税前工资', '实发工资', '养老保险', '医疗保险', '失业保险', '工伤保险', '生育保险', '公积金', '住房公积金', '个税', '其它补扣小计']);

function formatValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '-';
    return moneyFields.has(field) ? value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(value);
  }
  return String(value);
}

function FieldGrid({ title, record }: { title: string; record?: Record<string, unknown> | null }) {
  const entries = Object.entries(record || {}).filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (entries.length === 0) return null;

  return (
    <Card className="border border-gray-200">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {entries.map(([field, value]) => (
            <div key={field} className="rounded-lg border border-gray-100 bg-white p-3">
              <p className="text-xs text-gray-500">{field}</p>
              <p className="mt-1 break-words text-base font-semibold text-gray-900">{formatValue(field, value)}</p>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export function PayrollHistory() {
  const { user } = useAuthStore();
  const { records, fetchMyRecords } = usePerformanceStore();
  const [period, setPeriod] = useState(getDefaultAssessmentMonth());
  const [payslip, setPayslip] = useState<PayslipPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [disputeReason, setDisputeReason] = useState('');
  const [contactHint, setContactHint] = useState('');
  const [disputeSubmitting, setDisputeSubmitting] = useState(false);
  const [disputeMessage, setDisputeMessage] = useState('');

  useEffect(() => {
    if (user) fetchMyRecords(user.id);
  }, [user, fetchMyRecords]);

  useEffect(() => {
    setLoading(true);
    setError('');
    salaryIntegrationApi.getMyPayslip(period)
      .then((response) => {
        if (response.success) {
          setPayslip(response.data || null);
        } else {
          setPayslip(null);
          setError(response.message || '工资条暂不可查');
        }
      })
      .catch((err) => {
        setPayslip(null);
        setError(err?.message || '工资条暂不可查');
      })
      .finally(() => setLoading(false));
  }, [period]);

  const refreshPayslip = () => {
    setLoading(true);
    setError('');
    return salaryIntegrationApi.getMyPayslip(period)
      .then((response) => {
        if (response.success) {
          setPayslip(response.data || null);
        } else {
          setPayslip(null);
          setError(response.message || '工资条暂不可查');
        }
      })
      .catch((err) => {
        setPayslip(null);
        setError(err?.message || '工资条暂不可查');
      })
      .finally(() => setLoading(false));
  };

  const submitDispute = async () => {
    const reason = disputeReason.trim();
    if (!reason) {
      setDisputeMessage('请先填写异议内容。');
      return;
    }
    setDisputeSubmitting(true);
    setDisputeMessage('');
    try {
      const response = await salaryIntegrationApi.submitMyPayslipDispute({
        period,
        reason,
        contactHint: contactHint.trim(),
      });
      if (!response.success) {
        setDisputeMessage(response.message || '提交失败，请稍后再试。');
        return;
      }
      setDisputeReason('');
      setContactHint('');
      setDisputeMessage(response.message || '异议已提交。');
      await refreshPayslip();
    } catch (err: any) {
      setDisputeMessage(err?.message || '提交失败，请稍后再试。');
    } finally {
      setDisputeSubmitting(false);
    }
  };

  const starRecords = useMemo(
    () => records
      .filter((record) => record.monthlyStarRecommended)
      .sort((a, b) => b.month.localeCompare(a.month)),
    [records]
  );

  const payrollRecord = payslip?.payroll_record || {};
  const summaryFields = ['税前工资', '实发工资', '绩效工资', '绩效系数', '绩效结果状态']
    .filter((field) => Object.prototype.hasOwnProperty.call(payrollRecord, field));
  const calculationRows = payslip?.calculation_breakdown_rows || [];
  const hrRewardRecords = payslip?.hr_reward_records || [];
  const hasRewardRecords = starRecords.length > 0 || hrRewardRecords.length > 0;
  const reviewStatus = payslip?.review_status;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <Button asChild variant="ghost" className="-ml-3 mb-2">
            <Link to="/employee/dashboard">
              <ArrowLeft className="mr-2 h-4 w-4" />
              返回工作台
            </Link>
          </Button>
          <h1 className="text-2xl font-bold text-gray-900">工资条与奖励记录</h1>
          <p className="mt-1 text-sm text-gray-500">按月份查看已发布工资条、核算明细和过往每月之星记录。</p>
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2">
          <CalendarDays className="h-4 w-4 text-gray-500" />
          <Input
            type="month"
            value={period}
            onChange={(event) => setPeriod(event.target.value || getDefaultAssessmentMonth())}
            className="h-9 w-40 border-0 p-0 focus-visible:ring-0"
          />
        </div>
      </div>

      <Card className="border border-gray-200">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <WalletCards className="h-5 w-5 text-emerald-600" />
            {payslip?.period_label || period} 工资条
          </CardTitle>
          <CardDescription>数据来自薪资系统正式发布批次。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">正在读取工资条...</div>
          ) : error ? (
            <div className="rounded-lg border border-amber-100 bg-amber-50 p-4 text-sm text-amber-700">{error}</div>
          ) : !payslip?.available ? (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">
              {payslip?.period_label || period} 暂无已发布工资条。
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
                {summaryFields.map((field) => (
                  <div key={field} className="rounded-lg border border-gray-100 bg-white p-3">
                    <p className="text-xs text-gray-500">{field}</p>
                    <p className="mt-1 break-words text-base font-semibold text-gray-900">{formatValue(field, payrollRecord[field])}</p>
                  </div>
                ))}
              </div>
              {payrollRecord['绩效提醒说明'] && (
                <div className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-700">
                  {formatValue('绩效提醒说明', payrollRecord['绩效提醒说明'])}
                </div>
              )}
              {calculationRows.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-gray-100">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-gray-50 text-xs text-gray-500">
                      <tr>
                        <th className="px-3 py-2">模块</th>
                        <th className="px-3 py-2">项目</th>
                        <th className="px-3 py-2">取数依据</th>
                        <th className="px-3 py-2">计算过程</th>
                        <th className="px-3 py-2">结果</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 bg-white">
                      {calculationRows.map((row, index) => (
                        <tr key={`${row.group}-${row.item}-${index}`}>
                          <td className="px-3 py-2 text-gray-500">{row.group}</td>
                          <td className="px-3 py-2 text-gray-900">{row.item}</td>
                          <td className="px-3 py-2 text-gray-600">{row.basis || '-'}</td>
                          <td className="px-3 py-2 text-gray-600">{row.formula || '-'}</td>
                          <td className="px-3 py-2 font-medium text-gray-900">{formatValue(row.item, row.value)}</td>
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

      <FieldGrid title="工资字段明细" record={payslip?.payroll_record} />
      <FieldGrid title="考勤字段明细" record={payslip?.attendance_record} />

      <Card className="border border-gray-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">工资核对反馈</CardTitle>
          <CardDescription>未提交异议时，系统默认视为已核对；有问题时在这里留痕给人事/财务处理。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!payslip?.available ? (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">
              当前月份暂无已发布工资条，暂不能提交异议。
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-gray-100 bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge className={reviewStatus?.status === 'disputed' ? 'bg-amber-100 text-amber-700' : reviewStatus?.status === 'resolved' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}>
                    {reviewStatus?.label || '默认已核对'}
                  </Badge>
                  {reviewStatus?.latest_dispute?.created_at && (
                    <span className="text-xs text-gray-500">最近提交：{new Date(reviewStatus.latest_dispute.created_at).toLocaleString('zh-CN')}</span>
                  )}
                </div>
                <p className="mt-2 text-sm text-gray-600">{reviewStatus?.hint || '如无反馈，系统默认视为已核对。'}</p>
                {reviewStatus?.latest_dispute?.dispute_reason && (
                  <p className="mt-2 whitespace-pre-wrap rounded-md bg-gray-50 p-3 text-sm text-gray-600">
                    {reviewStatus.latest_dispute.dispute_reason}
                  </p>
                )}
              </div>
              <div className="space-y-3">
                <Textarea
                  value={disputeReason}
                  onChange={(event) => setDisputeReason(event.target.value.slice(0, 1000))}
                  placeholder="填写工资条中有疑问的项目、金额和原因"
                  className="min-h-28"
                />
                <Input
                  value={contactHint}
                  onChange={(event) => setContactHint(event.target.value.slice(0, 255))}
                  placeholder="联系方式或补充说明，可不填"
                />
                <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                  <p className="text-xs text-gray-500">异议会提交到薪资系统留档，状态由人事/财务后续处理。</p>
                  <Button onClick={submitDispute} disabled={disputeSubmitting || !disputeReason.trim()}>
                    {disputeSubmitting ? '提交中...' : '提交工资异议'}
                  </Button>
                </div>
                {disputeMessage && (
                  <div className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-700">
                    {disputeMessage}
                  </div>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card className="border border-gray-200">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Gift className="h-5 w-5 text-purple-600" />
            奖励记录
          </CardTitle>
          <CardDescription>合并展示绩效系统每月之星和人事档案奖惩记录；每月之星为线下礼品卡，不进入工资现金发放。</CardDescription>
        </CardHeader>
        <CardContent>
          {!hasRewardRecords ? (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">暂无奖励记录。</div>
          ) : (
            <div className="divide-y rounded-lg border border-gray-100 bg-white">
              {starRecords.map((record) => (
                <div key={record.id} className="flex flex-col gap-2 p-4 md:flex-row md:items-start md:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-gray-900">{record.month}</span>
                      <Badge className="bg-purple-100 text-purple-700">{record.monthlyStarCategory || '每月之星'}</Badge>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-gray-600">{record.monthlyStarReason || '已获得每月之星推荐。'}</p>
                  </div>
                  <Badge variant="outline" className="w-fit">线下礼品卡</Badge>
                </div>
              ))}
              {hrRewardRecords.map((record) => (
                <div key={`hr-${record.id}`} className="flex flex-col gap-2 p-4 md:flex-row md:items-start md:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-gray-900">{record.occurrence_date || '未记录日期'}</span>
                      <Badge className={String(record.type || '').includes('惩') ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}>
                        {record.type || '奖惩记录'}
                      </Badge>
                      {record.mechanism && <Badge variant="outline">{record.mechanism}</Badge>}
                      <Badge variant="outline">人事档案</Badge>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-gray-700">{record.reason || record.result || '人事档案记录。'}</p>
                    {record.result && record.reason !== record.result && (
                      <p className="mt-1 whitespace-pre-wrap text-sm text-gray-500">处理结果：{record.result}</p>
                    )}
                    {record.approval_record && (
                      <p className="mt-1 whitespace-pre-wrap text-xs text-gray-500">审批记录：{record.approval_record}</p>
                    )}
                  </div>
                  <Badge variant="outline" className="w-fit">
                    {record.is_announced ? '已通报' : '未通报'}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
