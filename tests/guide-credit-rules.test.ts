import { describe, expect, it } from "vitest";
import { guideContent } from "@/app/guide/content";

describe("Published credit rules", () => {
  it.each(["zh", "en"] as const)("keeps %s fees free of formulas and internal billing steps", locale => {
    const section = guideContent[locale].find(s => s.id === "credits")!;
    const text = JSON.stringify(section);
    expect(text).not.toMatch(/向上取整|×|÷|总费用＝|总积分＝|预留|后台检测|ceiling\(|reservation|reserved|server probes|From quote to settlement/i);
  });

  it.each(["zh", "en"] as const)("publishes live pricing and allowances in %s", locale => {
    const topics = guideContent[locale].find(s => s.id === "credits")!.topics;
    const image = topics.find(t => /图片分析积分|Image analysis credits/.test(t.title))!.table!;
    expect(image.rows).toEqual([["DeepSeek V4.1 Flash", "2"], ["Gemini 3.6 Flash", "4"]]);
    const tables = topics.filter(t => t.table && !/图片分析积分|Image analysis credits/.test(t.title)).map(t => t.table!);
    expect(tables).toHaveLength(7);
    for (const table of tables) for (const row of table.rows) expect(row).toHaveLength(table.columns.length);
    expect(tables[0].rows.map(r => r.slice(1))).toEqual([["34.90", "200", "20", "12"], ["89.90", "650", "60", "30"], ["199.00", "1500", "150", "61"]]);
    expect(tables[3].rows.find(r => r[0] === "Wan 2.6" && r[1] === "720p")?.[4]).toBe("29");
    expect(tables[3].rows.find(r => r[0] === "Seedance Fast")?.[4]).toBe("49");
    expect(tables[4].rows).toEqual([["Veo 3.1 Lite", "13", "15", "59"], ["Veo 3.1 Fast", "25", "27", "70"], ["Veo 3.1 Quality", "97", "98", "-"]]);
    expect(tables[5].rows.find(r => r[0] === "Seedance Fast")?.[6]).toBe("87");
    expect(tables[6].rows.find(r => r[0] === "Wan 2.7")?.[4]).toBe("-");
    expect(tables[1].rows.map(r => r[1])).toEqual(["1", "2", "5", "10"]);
    expect(tables[2].columns).toHaveLength(3);
    expect(tables[2].columns[2]).toContain("GPT-6.3 Astra");
    expect(tables[2].columns[1]).toContain("Gemini 3.6 Flash");
    expect(tables[2].rows.map(r => r.slice(1))).toEqual([["2", "41"], ["3", "43"], ["5", "45"]]);
    expect(JSON.stringify(topics)).not.toMatch(/Gemini 2\.5 Pro|HappyHorse|Grok|Kling Omni/i);
    expect(tables[2].columns.join(" ")).not.toMatch(/总积分|total/i);
  });
});
