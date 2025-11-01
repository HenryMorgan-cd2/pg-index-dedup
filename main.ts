// Process indexes: CSV -> JSON -> Analyze -> Generate fix.sql
// Usage: deno run --allow-read --allow-write main.ts [input.csv]
// Default: indexes.csv

interface Index {
  schemaname: string;
  tablename: string;
  indexname: string;
  indexdef: string;
  columns?: string[];
  unique?: boolean;
}

// CSV parsing functions
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let currentField = "";
  let currentRow: string[] = [];
  let insideQuotes = false;

  const pushField = () => {
    currentRow.push(currentField);
    currentField = "";
  };

  const pushRow = () => {
    if (insideQuotes) return;
    pushField();
    rows.push(currentRow);
    currentRow = [];
  };

  const len = text.length;
  for (let i = 0; i < len; i++) {
    const char = text[i];

    if (insideQuotes) {
      if (char === '"') {
        const next = text[i + 1];
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          insideQuotes = false;
        }
      } else {
        currentField += char;
      }
      continue;
    }

    if (char === '"') {
      insideQuotes = true;
      continue;
    }

    if (char === delimiter) {
      pushField();
      continue;
    }

    if (char === '\n') {
      pushRow();
      continue;
    }

    if (char === '\r') {
      const next = text[i + 1];
      if (next === '\n') {
        i++;
      }
      pushRow();
      continue;
    }

    currentField += char;
  }

  if (insideQuotes) {
    insideQuotes = false;
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    pushRow();
  }

  return rows;
}

function rowsToObjects(rows: string[][]): Record<string, string>[] {
  if (rows.length === 0) return [];
  const headers = rows[0];
  const objects: Record<string, string>[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 0 || (row.length === 1 && row[0] === "")) {
      continue;
    }
    const obj: Record<string, string> = {};
    const n = Math.min(headers.length, row.length);
    for (let c = 0; c < n; c++) {
      obj[headers[c]] = row[c];
    }
    for (let c = n; c < headers.length; c++) {
      obj[headers[c]] = "";
    }
    objects.push(obj);
  }
  return objects;
}

function deriveOutputPath(inputPath: string): string {
  const dot = inputPath.lastIndexOf('.')
  if (dot > 0) return inputPath.slice(0, dot) + ".json";
  return inputPath + ".json";
}

// Index processing functions
function extractColumns(indexdef: string): string[] {
  const btreeIdx = indexdef.indexOf("USING btree");
  if (btreeIdx === -1) return [];
  
  const startIdx = indexdef.indexOf("(", btreeIdx);
  if (startIdx === -1) return [];
  
  let depth = 0;
  let endIdx = startIdx;
  for (let i = startIdx; i < indexdef.length; i++) {
    if (indexdef[i] === '(') depth++;
    if (indexdef[i] === ')') depth--;
    if (depth === 0) {
      endIdx = i;
      break;
    }
  }
  
  const columnsDef = indexdef.slice(startIdx + 1, endIdx);
  
  const columns: string[] = [];
  let current = "";
  depth = 0;
  
  for (const char of columnsDef) {
    if (char === '(') {
      depth++;
      current += char;
    } else if (char === ')') {
      depth--;
      current += char;
    } else if (char === ',' && depth === 0) {
      columns.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) {
    columns.push(current.trim());
  }
  
  return columns.map(col => {
    const original = col.trim();
    
    const castMatch = original.match(/^\(\((\w+)\)::(\w+)\)$/);
    if (castMatch) {
      return `${castMatch[1]}::${castMatch[2]}`;
    }
    
    if (original.includes("::")) {
      console.warn(`Warning: Found cast in column definition: "${original}"`);
      let cleaned = original;
      while (cleaned.startsWith('(') && cleaned.endsWith(')') && !cleaned.match(/^\([^)]*::[^)]*\)$/)) {
        cleaned = cleaned.slice(1, -1).trim();
      }
      return cleaned;
    }
    
    let cleaned = original;
    while (cleaned.startsWith('(') && cleaned.endsWith(')')) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    return cleaned;
  });
}

function isUnique(indexdef: string): boolean {
  return indexdef.startsWith("CREATE UNIQUE INDEX");
}

// Analysis functions
function getIndexKey(index: Index): string {
  return `${index.schemaname}.${index.tablename}:${index.columns?.join(",") || ""}`;
}

function columnsMatch(cols1: string[], cols2: string[]): boolean {
  if (cols1.length !== cols2.length) return false;
  return cols1.every((col, i) => col === cols2[i]);
}

async function main() {
  const inputPath = Deno.args[0] ?? "indexes.csv";
  const jsonPath = deriveOutputPath(inputPath);
  
  console.log("=== Step 1: Parsing CSV ===\n");
  const csvTextRaw = await Deno.readTextFile(inputPath);
  const csvText = stripBom(csvTextRaw);
  const rows = parseCsv(csvText, ",");
  const objects = rowsToObjects(rows);
  console.log(`Parsed ${objects.length} indexes from ${inputPath}\n`);
  
  console.log("=== Step 2: Processing indexes ===\n");
  const indexes: Index[] = objects as unknown as Index[];
  for (const index of indexes) {
    index.unique = isUnique(index.indexdef);
    index.columns = extractColumns(index.indexdef);
  }
  console.log(`Added columns and unique attributes to ${indexes.length} indexes\n`);
  
  console.log("=== Step 3: Saving JSON ===\n");
  const json = JSON.stringify(indexes, null, 2);
  await Deno.writeTextFile(jsonPath, json);
  console.log(`Saved to ${jsonPath}\n`);
  
  console.log("=== Step 4: Checking for duplicates ===\n");
  const indexMap = new Map<string, Index[]>();
  
  for (const index of indexes) {
    const key = getIndexKey(index);
    if (!indexMap.has(key)) {
      indexMap.set(key, []);
    }
    indexMap.get(key)!.push(index);
  }
  
  const duplicates: Array<{ key: string; indexes: Index[] }> = [];
  const redundantNonUnique: Array<{ key: string; uniqueIndex: Index; nonUniqueIndex: Index }> = [];
  
  for (const [key, indexList] of indexMap.entries()) {
    if (indexList.length > 1) {
      const allSameColumns = indexList.every(idx => 
        columnsMatch(idx.columns || [], indexList[0].columns || [])
      );
      
      if (allSameColumns) {
        const uniqueIndexes = indexList.filter(idx => idx.unique);
        const nonUniqueIndexes = indexList.filter(idx => !idx.unique);
        
        if (uniqueIndexes.length > 0 && nonUniqueIndexes.length > 0) {
          for (const uniqueIdx of uniqueIndexes) {
            for (const nonUniqueIdx of nonUniqueIndexes) {
              redundantNonUnique.push({
                key,
                uniqueIndex: uniqueIdx,
                nonUniqueIndex: nonUniqueIdx
              });
            }
          }
        } else {
          duplicates.push({ key, indexes: indexList });
        }
      }
    }
  }
  
  if (duplicates.length === 0) {
    console.log("✓ No duplicate indexes found\n");
  } else {
    console.log(`Found ${duplicates.length} set(s) of duplicate indexes:\n`);
    for (const dup of duplicates) {
      console.log(`Table: ${dup.key}`);
      for (const idx of dup.indexes) {
        console.log(`  - ${idx.indexname} (${idx.unique ? "UNIQUE" : "non-unique"})`);
      }
      console.log();
    }
  }
  
  console.log("=== Step 5: Checking for redundant non-unique indexes ===\n");
  
  if (redundantNonUnique.length === 0) {
    console.log("✓ No redundant non-unique indexes found\n");
  } else {
    console.log(`Found ${redundantNonUnique.length} redundant non-unique index(es):\n`);
    for (const item of redundantNonUnique) {
      console.log(`Table: ${item.key}`);
      console.log(`  UNIQUE: ${item.uniqueIndex.indexname}`);
      console.log(`  Non-unique (can delete): ${item.nonUniqueIndex.indexname}`);
      console.log();
    }
  }
  
  console.log("=== Step 6: Generating fix.sql ===\n");
  const dropStatements: string[] = [];
  
  for (const dup of duplicates) {
    for (let i = 1; i < dup.indexes.length; i++) {
      const idx = dup.indexes[i];
      dropStatements.push(`DROP INDEX IF EXISTS "${idx.schemaname}"."${idx.indexname}";`);
    }
  }
  
  for (const item of redundantNonUnique) {
    dropStatements.push(`DROP INDEX IF EXISTS "${item.nonUniqueIndex.schemaname}"."${item.nonUniqueIndex.indexname}";`);
  }
  
  if (dropStatements.length > 0) {
    const sqlContent = `-- Fix SQL: Remove duplicate and redundant indexes\n-- Generated by main.ts\n\n${dropStatements.join("\n")}\n`;
    await Deno.writeTextFile("fix.sql", sqlContent);
    console.log(`Generated fix.sql with ${dropStatements.length} DROP INDEX statement(s)\n`);
  } else {
    console.log(`No fix.sql file generated (no indexes to drop)\n`);
  }
}

if (import.meta.main) {
  await main();
}
