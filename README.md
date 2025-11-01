# Index Deduplication Tool

A Deno script to analyze PostgreSQL indexes, identify duplicates and redundant non-unique indexes, and generate SQL to remove them.

## Getting Started

### 1. Export Index Data from PostgreSQL

Run this SQL query to export your indexes to CSV:

```sql
SELECT
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
ORDER BY tablename, indexname;
```

Save the results as `indexes.csv` (with headers).

### 2. Run the Script

```bash
deno run --allow-read --allow-write main.ts
```

Or specify a different CSV file:

```bash
deno run --allow-read --allow-write main.ts path/to/your.csv
```

## What It Does

The script performs the following steps:

1. **Parses CSV** - Converts `indexes.csv` to JSON format
2. **Processes indexes** - Extracts column names and identifies unique indexes
3. **Saves JSON** - Writes `indexes.json` with enriched data
4. **Checks for duplicates** - Finds indexes with identical columns on the same table
5. **Checks for redundant non-unique** - Finds cases where both unique and non-unique indexes exist on the same columns
6. **Generates fix.sql** - Creates SQL file with DROP INDEX statements

## Output Files

- **indexes.json** - Processed indexes with `columns` and `unique` attributes
- **fix.sql** - SQL file containing DROP INDEX statements for duplicates and redundant indexes

## Example Output

The script will output:

```
=== Step 1: Parsing CSV ===
Parsed 2081 indexes from indexes.csv

=== Step 2: Processing indexes ===
Added columns and unique attributes to 2081 indexes

=== Step 3: Saving JSON ===
Saved to indexes.json

=== Step 4: Checking for duplicates ===
✓ No duplicate indexes found

=== Step 5: Checking for redundant non-unique indexes ===
✓ No redundant non-unique indexes found

=== Step 6: Generating fix.sql ===
No fix.sql file generated (no indexes to drop)
```

## Fix SQL Format

The generated `fix.sql` file contains statements like:

```sql
DROP INDEX IF EXISTS "public"."index_name";
```

All identifiers are quoted to handle mixed-case names correctly.

## Notes

- The script preserves cast information (e.g., `((id)::text)` becomes `id::text` in columns)
- Duplicate indexes keep the first one, others are marked for deletion
- When both unique and non-unique indexes exist on the same columns, only the non-unique ones are marked for deletion

