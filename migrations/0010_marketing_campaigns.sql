CREATE TABLE marketing_ad_units (
 account_key TEXT NOT NULL,
 unit_id TEXT NOT NULL,
 platform TEXT NOT NULL,
 external_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 campaign_name TEXT NOT NULL,
 adset_name TEXT,
 targets TEXT NOT NULL DEFAULT '[]',
 updated_at TEXT NOT NULL,
 PRIMARY KEY (account_key, unit_id)
);
CREATE TABLE marketing_ad_daily (
 account_key TEXT NOT NULL,
 unit_id TEXT NOT NULL,
 date TEXT NOT NULL,
 spend REAL NOT NULL,
 currency TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 hidden INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY (account_key, unit_id, date)
);
CREATE INDEX marketing_ad_daily_date ON marketing_ad_daily(date);
CREATE TABLE marketing_ad_mappings (
 account_key TEXT NOT NULL,
 scope TEXT NOT NULL,
 target_id TEXT NOT NULL,
 assignment TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY (account_key, scope, target_id)
);
