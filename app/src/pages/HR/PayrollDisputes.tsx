import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Search, WalletCards } from 'lucide-react';
import { salaryIntegrationApi } from '@/services/api';
import { useAuthStore } from '@/stores/authStore';
import { getDefaultAssessmentMonth } from '@/lib/assessmentMonth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

interface PayrollDispute {
  id: number;
  period: string;
  employee_name: string;
  department_display?: string;
  dispute_reason: string;
  contact_hint?: string;
  source?: string;
  is_resolved?: boolean;
  resolution_note?: string;
  resolved_by?: string;
  resolved_at?: string;
  created_at?: string;
}

interface DisputeSummary {
  total: number;
  open: number;
  resolved: number;
}

function formatDate(value?: string) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN');
}

export default function PayrollDisputes() {
  const { user } = useAuthStore();
  const [period, setPeriod] = useState('');
  const [status, setStatus] = useState<'open' | 'resolved' | 'all'>('open');
  const [items, setItems] = useState<PayrollDispute[]>([]);
  const [summary, setSummary] = useState<DisputeSummary>({ total: 0, open: 0, resolved: 0 });
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [resolutionNotes, setResolutionNotes] = useState<Record<number, string>>({});
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const canResolve = ['hr', 'admin', 'gm'].includes(String(user?.role || ''));

  const loadData = () => {
    setLoading(true);
    setMessage('');
    salaryIntegrationApi.getPayrollDisputes({ period, status })
      .then((response) => {
        if (!response.success) throw new Error(response.message || '工资异议加载失败');
        setItems(response.data?.items || []);
        setSummary(response.data?.summary || { total: 0, open: 0, resolved: 0 });
      })
      .catch((error) => {
        setItems([]);
        setSummary({ total: 0, open: 0, resolved: 0 });
        setMessage(error?.message || '工资异议加载失败');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [period, status]);

  const headline = useMemo(() => {
    if (status === 'resolved') return `已处理 ${summary.resolved} 条`;
    if (status === 'all') return `共 ${summary.total} 条，待处理 ${summary.open} 条`;
    return `待处理 ${summary.open} 条`;
  }, [status, summary]);

  const resolveItem = async (item: PayrollDispute) => {
    const note = String(resolutionNotes[item.id] || '').trim();
    if (!note) {
      setMessage('请先填写处理说明。');
      return;
    }
    setResolvingId(item.id);
    setMessage('');
    try {
      const response = await salaryIntegrationApi.resolvePayrollDispute(item.id, note);
      if (!response.success) throw new Error(response.message || '处理失败');
      setResolutionNotes((prev) => ({ ...prev, [item.id]: '' }));
      setMessage('已标记为处理完成。');
      loadData();
    } catch (error: any) {
      setMessage(error?.message || '处理失败');
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">工资异议</h1>
          <p className="mt-1 text-sm text-gray-500">员工提交工资异议后，会在这里按权限显示；负责人只看与自己相关的记录。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="month"
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
            placeholder={getDefaultAssessmentMonth()}
            className="w-40"
          />
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as 'open' | 'resolved' | 'all')}
            className="h-9 rounded-md border border-gray-200 bg-white px-3 text-sm"
          >
            <option value="open">待处理</option>
            <option value="resolved">已处理</option>
            <option value="all">全部</option>
          </select>
          <Button variant="outline" onClick={loadData} disabled={loading}>
            <Search className="h-4 w-4" />
            刷新
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card className="border border-gray-200">
          <CardContent className="flex items-center gap-3 p-4">
            <AlertTriangle className="h-5 w-5 text-amber-600" />
            <div>
              <p className="text-xs text-gray-500">当前筛选</p>
              <p className="text-xl font-semibold text-gray-900">{headline}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="border border-gray-200">
          <CardContent className="flex items-center gap-3 p-4">
            <WalletCards className="h-5 w-5 text-emerald-600" />
            <div>
              <p className="text-xs text-gray-500">员工核对口径</p>
              <p className="text-sm font-semibold text-gray-900">无异议默认进入下一步</p>
            </div>
          </CardContent>
        </Card>
        <Card className="border border-gray-200">
          <CardContent className="flex items-center gap-3 p-4">
            <CheckCircle2 className="h-5 w-5 text-blue-600" />
            <div>
              <p className="text-xs text-gray-500">已处理</p>
              <p className="text-xl font-semibold text-gray-900">{summary.resolved}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {message && <div className="rounded-lg border border-amber-100 bg-amber-50 p-3 text-sm text-amber-700">{message}</div>}

      <Card className="border border-gray-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">异议列表</CardTitle>
          <CardDescription>旷敏确认并推送员工核对后，员工提交的异议会进入此列表。</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">正在加载...</div>
          ) : items.length === 0 ? (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-500">当前没有工资异议。</div>
          ) : (
            <div className="divide-y rounded-lg border border-gray-100 bg-white">
              {items.map((item) => (
                <div key={item.id} className="space-y-3 p-4">
                  <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-gray-900">{item.employee_name}</span>
                        <Badge variant="outline">{item.period}</Badge>
                        <Badge className={item.is_resolved ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'}>
                          {item.is_resolved ? '已处理' : '待处理'}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-gray-500">
                        {item.department_display || '未匹配部门'} · 提交时间 {formatDate(item.created_at)}
                      </p>
                    </div>
                    <Badge variant="outline" className="w-fit">{item.source === 'performance_system' ? '绩效统一入口' : '薪资员工入口'}</Badge>
                  </div>
                  <p className="whitespace-pre-wrap rounded-md bg-gray-50 p-3 text-sm text-gray-700">{item.dispute_reason}</p>
                  {item.contact_hint && <p className="text-sm text-gray-500">联系方式/补充说明：{item.contact_hint}</p>}
                  {item.is_resolved ? (
                    <div className="rounded-md border border-blue-100 bg-blue-50 p-3 text-sm text-blue-700">
                      <p>处理说明：{item.resolution_note || '-'}</p>
                      <p className="mt-1 text-xs">处理人：{item.resolved_by || '-'} · {formatDate(item.resolved_at)}</p>
                    </div>
                  ) : canResolve ? (
                    <div className="space-y-2 rounded-md border border-gray-100 p-3">
                      <Textarea
                        value={resolutionNotes[item.id] || ''}
                        onChange={(event) => setResolutionNotes((prev) => ({ ...prev, [item.id]: event.target.value.slice(0, 500) }))}
                        placeholder="填写处理说明，例如：已核对考勤/餐补/加班明细，调整已进入本月工资。"
                        className="min-h-20"
                      />
                      <div className="flex justify-end">
                        <Button onClick={() => resolveItem(item)} disabled={resolvingId === item.id || !String(resolutionNotes[item.id] || '').trim()}>
                          {resolvingId === item.id ? '处理中...' : '标记已处理'}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
