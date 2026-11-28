package reactorterminology

import (
	"context"
	"fmt"
	"strings"
)

// defaultCategory 与旧版 terminology/schema.ts 保持一致。
const defaultCategory = "自定义"

var terminologyCategories = []string{
	"核安全术语",
	"设备术语",
	"工艺术语",
	"建筑术语",
	"电气术语",
	"自定义",
}

type builtinTerm struct {
	Term     string
	Category string
	Aliases  []string
}

// builtinTerms 逐条迁移自旧版 server/packages/server/src/terminology/builtin.ts（112 条）。
var builtinTerms = []builtinTerm{
	{Term: "NPSH", Category: "工艺术语", Aliases: []string{"net positive suction head", "净正吸入压头"}},
	{Term: "RUNOUT", Category: "工艺术语", Aliases: []string{"run-out", "跑流量"}},
	{Term: "冷态功能试验", Category: "工艺术语", Aliases: []string{"CFT", "cold functional test"}},
	{Term: "安全壳密封性试验", Category: "工艺术语", Aliases: []string{"containment leak rate test", "CLRT"}},
	{Term: "富集度", Category: "工艺术语", Aliases: []string{"enrichment", "铀富集度"}},
	{Term: "氙效应", Category: "工艺术语", Aliases: []string{"xenon effect", "氙毒"}},
	{Term: "水压试验", Category: "工艺术语", Aliases: []string{"hydrostatic test", "压力试验"}},
	{Term: "汽蚀余量", Category: "工艺术语", Aliases: []string{"cavitation margin", "有效汽蚀余量"}},
	{Term: "泄漏率", Category: "工艺术语", Aliases: []string{"leakage rate"}},
	{Term: "满功率", Category: "工艺术语", Aliases: []string{"full power", "额定功率"}},
	{Term: "热功率", Category: "工艺术语", Aliases: []string{"thermal power", "堆芯热功率"}},
	{Term: "热态功能试验", Category: "工艺术语", Aliases: []string{"HFT", "hot functional test"}},
	{Term: "燃耗", Category: "工艺术语", Aliases: []string{"burnup", "燃料燃耗"}},
	{Term: "电功率", Category: "工艺术语", Aliases: []string{"electrical power", "电输出功率"}},
	{Term: "硼稀释", Category: "工艺术语", Aliases: []string{"boron dilution"}},
	{Term: "碘坑", Category: "工艺术语", Aliases: []string{"iodine pit", "碘坑效应"}},
	{Term: "给水", Category: "工艺术语", Aliases: []string{"feedwater"}},
	{Term: "过冷度", Category: "工艺术语", Aliases: []string{"subcooling", "欠热度"}},
	{Term: "额定功率", Category: "工艺术语", Aliases: []string{"rated power", "名义功率"}},
	{Term: "饱和温度", Category: "工艺术语", Aliases: []string{"saturation temperature"}},
	{Term: "伸缩缝", Category: "建筑术语", Aliases: []string{"expansion joint"}},
	{Term: "大体积混凝土", Category: "建筑术语", Aliases: []string{"mass concrete"}},
	{Term: "安全壳穹顶", Category: "建筑术语", Aliases: []string{"containment dome", "穹顶"}},
	{Term: "屏蔽墙", Category: "建筑术语", Aliases: []string{"shielding wall", "生物屏蔽"}},
	{Term: "施工缝", Category: "建筑术语", Aliases: []string{"construction joint"}},
	{Term: "核岛筏基", Category: "建筑术语", Aliases: []string{"nuclear island raft", "NI筏基"}},
	{Term: "钢衬里", Category: "建筑术语", Aliases: []string{"steel liner", "衬里"}},
	{Term: "预埋件", Category: "建筑术语", Aliases: []string{"embedded part"}},
	{Term: "预应力", Category: "建筑术语", Aliases: []string{"prestressed", "预应力混凝土"}},
	{Term: "一回路", Category: "核安全术语", Aliases: []string{"一次侧", "primary circuit", "主回路"}},
	{Term: "专设安全设施", Category: "核安全术语", Aliases: []string{"专设安全系统", "ESF", "engineered safety feature"}},
	{Term: "临界", Category: "核安全术语", Aliases: []string{"critical", "临界状态"}},
	{Term: "乏燃料", Category: "核安全术语", Aliases: []string{"spent fuel", "废燃料"}},
	{Term: "二回路", Category: "核安全术语", Aliases: []string{"二次侧", "secondary circuit"}},
	{Term: "余热排出", Category: "核安全术语", Aliases: []string{"RHR", "residual heat removal", "余热导出"}},
	{Term: "停堆", Category: "核安全术语", Aliases: []string{"shutdown", "scram", "紧急停堆"}},
	{Term: "停堆深度", Category: "核安全术语", Aliases: []string{"shutdown margin", "SDM"}},
	{Term: "停机", Category: "核安全术语", Aliases: []string{"shutdown", "机组停运"}},
	{Term: "冗余", Category: "核安全术语", Aliases: []string{"redundancy", "冗余设计"}},
	{Term: "冷却剂", Category: "核安全术语", Aliases: []string{"coolant"}},
	{Term: "剂量率", Category: "核安全术语", Aliases: []string{"dose rate", "辐射剂量率"}},
	{Term: "单一故障", Category: "核安全术语", Aliases: []string{"single failure", "单点故障"}},
	{Term: "卸料", Category: "核安全术语", Aliases: []string{"unloading", "燃料卸载"}},
	{Term: "反应堆", Category: "核安全术语", Aliases: []string{"reactor", "堆"}},
	{Term: "反应性", Category: "核安全术语", Aliases: []string{"reactivity"}},
	{Term: "在役检查", Category: "核安全术语", Aliases: []string{"ISI", "in-service inspection"}},
	{Term: "堆芯", Category: "核安全术语", Aliases: []string{"core", "反应堆堆芯"}},
	{Term: "多样性", Category: "核安全术语", Aliases: []string{"diversity", "多样性设计"}},
	{Term: "大修", Category: "核安全术语", Aliases: []string{"outage", "检修"}},
	{Term: "安全壳", Category: "核安全术语", Aliases: []string{"containment", "安全壳厂房"}},
	{Term: "安全壳喷淋", Category: "核安全术语", Aliases: []string{"喷淋", "containment spray", "CSS"}},
	{Term: "安全注射", Category: "核安全术语", Aliases: []string{"安注", "safety injection", "SI"}},
	{Term: "安全级", Category: "核安全术语", Aliases: []string{"安全重要", "safety class", "安全等级"}},
	{Term: "定期试验", Category: "核安全术语", Aliases: []string{"periodic test", "定期检验"}},
	{Term: "容积控制系统", Category: "核安全术语", Aliases: []string{"CVCS", "volume control system"}},
	{Term: "并网", Category: "核安全术语", Aliases: []string{"grid connection", "并网运行"}},
	{Term: "应急堆芯冷却", Category: "核安全术语", Aliases: []string{"ECCS", "emergency core cooling"}},
	{Term: "慢化剂", Category: "核安全术语", Aliases: []string{"moderator"}},
	{Term: "抗震", Category: "核安全术语", Aliases: []string{"seismic", "抗震设计", "抗地震"}},
	{Term: "换料大修", Category: "核安全术语", Aliases: []string{"refueling outage"}},
	{Term: "控制棒", Category: "核安全术语", Aliases: []string{"control rod", "控制棒组件"}},
	{Term: "放射性", Category: "核安全术语", Aliases: []string{"radioactivity"}},
	{Term: "故障安全", Category: "核安全术语", Aliases: []string{"fail-safe", "失效安全"}},
	{Term: "核安全文化", Category: "核安全术语", Aliases: []string{"nuclear safety culture"}},
	{Term: "核燃料", Category: "核安全术语", Aliases: []string{"nuclear fuel"}},
	{Term: "核级", Category: "核安全术语", Aliases: []string{"nuclear grade", "核安全级"}},
	{Term: "燃料水池", Category: "核安全术语", Aliases: []string{"fuel pool", "乏燃料水池", "SFP"}},
	{Term: "燃料组件", Category: "核安全术语", Aliases: []string{"fuel assembly", "燃料元件"}},
	{Term: "硼酸", Category: "核安全术语", Aliases: []string{"boric acid"}},
	{Term: "纠正性维修", Category: "核安全术语", Aliases: []string{"CM", "corrective maintenance"}},
	{Term: "纵深防御", Category: "核安全术语", Aliases: []string{"defence in depth", "深度防御"}},
	{Term: "装料", Category: "核安全术语", Aliases: []string{"loading", "燃料装载"}},
	{Term: "解列", Category: "核安全术语", Aliases: []string{"grid disconnection", "脱网"}},
	{Term: "质保", Category: "核安全术语", Aliases: []string{"质量保证", "QA", "quality assurance"}},
	{Term: "跳堆", Category: "核安全术语", Aliases: []string{"reactor trip", "停堆保护"}},
	{Term: "辐射防护", Category: "核安全术语", Aliases: []string{"radiation protection", "放射防护"}},
	{Term: "预防性维修", Category: "核安全术语", Aliases: []string{"PM", "preventive maintenance"}},
	{Term: "DCS", Category: "电气术语", Aliases: []string{"distributed control system", "分散控制系统"}},
	{Term: "三取二", Category: "电气术语", Aliases: []string{"2-out-of-3", "三取二逻辑"}},
	{Term: "不间断电源", Category: "电气术语", Aliases: []string{"UPS", "uninterruptible power supply"}},
	{Term: "中间量程", Category: "电气术语", Aliases: []string{"intermediate range", "IR"}},
	{Term: "仪控系统", Category: "电气术语", Aliases: []string{"I&C system", "instrumentation and control"}},
	{Term: "功率量程", Category: "电气术语", Aliases: []string{"power range", "PR"}},
	{Term: "厂外电源", Category: "电气术语", Aliases: []string{"offsite power", "外部电源"}},
	{Term: "反应堆保护系统", Category: "电气术语", Aliases: []string{"RPS", "reactor protection system"}},
	{Term: "四取二", Category: "电气术语", Aliases: []string{"2-out-of-4", "四取二逻辑"}},
	{Term: "应急母线", Category: "电气术语", Aliases: []string{"emergency bus", "应急配电母线"}},
	{Term: "旁通", Category: "电气术语", Aliases: []string{"bypass", "旁路"}},
	{Term: "源量程", Category: "电气术语", Aliases: []string{"source range", "SR"}},
	{Term: "电气贯穿件", Category: "电气术语", Aliases: []string{"electrical penetration", "EPA"}},
	{Term: "联锁", Category: "电气术语", Aliases: []string{"interlock", "闭锁"}},
	{Term: "主控制室", Category: "设备术语", Aliases: []string{"MCR", "main control room"}},
	{Term: "主泵", Category: "设备术语", Aliases: []string{"RCP", "reactor coolant pump", "冷却剂泵"}},
	{Term: "主管道", Category: "设备术语", Aliases: []string{"main pipe", "主回路管道", "RCS管道"}},
	{Term: "低压加热器", Category: "设备术语", Aliases: []string{"LP heater", "低加"}},
	{Term: "凝汽器", Category: "设备术语", Aliases: []string{"condenser", "冷凝器"}},
	{Term: "反应堆冷却剂系统", Category: "设备术语", Aliases: []string{"RCS", "reactor coolant system", "一回路系统"}},
	{Term: "反应堆压力容器", Category: "设备术语", Aliases: []string{"RPV", "reactor pressure vessel", "压力容器"}},
	{Term: "安全阀", Category: "设备术语", Aliases: []string{"safety valve", "安全泄放阀"}},
	{Term: "安注箱", Category: "设备术语", Aliases: []string{"accumulator", "蓄压箱", "安全注射箱"}},
	{Term: "常规岛", Category: "设备术语", Aliases: []string{"CI", "conventional island"}},
	{Term: "应急柴油机", Category: "设备术语", Aliases: []string{"EDG", "emergency diesel generator"}},
	{Term: "核岛", Category: "设备术语", Aliases: []string{"NI", "nuclear island"}},
	{Term: "止回阀", Category: "设备术语", Aliases: []string{"check valve", "单向阀"}},
	{Term: "汽水分离再热器", Category: "设备术语", Aliases: []string{"MSR", "moisture separator reheater"}},
	{Term: "汽轮机", Category: "设备术语", Aliases: []string{"turbine", "透平"}},
	{Term: "稳压器", Category: "设备术语", Aliases: []string{"pressurizer", "PRZ"}},
	{Term: "蒸汽发生器", Category: "设备术语", Aliases: []string{"SG", "steam generator", "蒸发器"}},
	{Term: "辅助给水系统", Category: "设备术语", Aliases: []string{"AFWS", "auxiliary feedwater system"}},
	{Term: "除氧器", Category: "设备术语", Aliases: []string{"deaerator"}},
	{Term: "隔离阀", Category: "设备术语", Aliases: []string{"isolation valve"}},
	{Term: "高压加热器", Category: "设备术语", Aliases: []string{"HP heater", "高加"}},
}

// seedBuiltin 每次启动执行，靠 (term, category) 唯一键吞掉已存在行。
func (s *Service) seedBuiltin(ctx context.Context) error {
	if len(builtinTerms) == 0 {
		return nil
	}
	var args []any
	var tuples []string
	for _, item := range builtinTerms {
		base := len(args)
		args = append(args, item.Term, item.Category, strings.Join(item.Aliases, ","))
		tuples = append(tuples, fmt.Sprintf("($%d, $%d, $%d, true)", base+1, base+2, base+3))
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO terminology (term, category, aliases, is_builtin)
		VALUES `+strings.Join(tuples, ", ")+`
		ON CONFLICT (term, category) DO NOTHING`, args...)
	return err
}
