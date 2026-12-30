import { Inject, Injectable } from "@nestjs/common";
import type { EventCategory, PricingRule } from "@opsgate/shared";
import { SqliteClientService } from "../sqlite-client.service.js";
import type { PricingRuleRow } from "../types/database-rows.types.js";

@Injectable()
export class PricingRulesRepository {
  constructor(@Inject(SqliteClientService) private readonly sqlite: SqliteClientService) {}

  list(category?: EventCategory): PricingRule[] {
    const rows = category
      ? (this.sqlite.db
          .prepare("SELECT * FROM pricing_rules WHERE category = ?")
          .all(category) as unknown as PricingRuleRow[])
      : (this.sqlite.db.prepare("SELECT * FROM pricing_rules ORDER BY id").all() as unknown as PricingRuleRow[]);

    return rows.map((row) => ({
      id: row.id,
      category: row.category as EventCategory,
      label: row.label,
      effortHoursMin: Number(row.effort_hours_min),
      effortHoursMax: Number(row.effort_hours_max),
      monthlyCostKrwMin: Number(row.monthly_cost_krw_min),
      monthlyCostKrwMax: Number(row.monthly_cost_krw_max),
      note: row.note,
    }));
  }
}
