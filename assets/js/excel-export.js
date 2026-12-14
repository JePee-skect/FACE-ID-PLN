/**
 * PLN PUSHARLIS - Shared Styled Excel (.xlsx) & CSV Exporter
 * Menghasilkan file Excel (.xlsx) resmi yang rapi: Kop PLN, Header berwarna,
 * Border sel lengkap, Status berwarna, Lebar kolom otomatis, Freeze Header,
 * Sheet Rekap Presensi + Sheet Ringkasan Pegawai, dan Fallback CSV sep=;.
 */

(function (global) {
  function sanitizeText(value) {
    let text = String(value == null ? '' : value).trim();
    if (/^[\t\r ]*[=+\-@]/.test(text)) {
      text = `'${text}`;
    }
    return text;
  }

  function formatDateDisplay(dateStr) {
    const s = String(dateStr || '').trim();
    const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      return `${match[3]}/${match[2]}/${match[1]}`;
    }
    return s || '-';
  }

  function formatTimeDisplay(timeStr) {
    const s = String(timeStr || '').trim();
    if (!s) return '-';
    const normalized = s.replace(/\./g, ':');
    return normalized.toUpperCase().includes('WIB') ? normalized : `${normalized} WIB`;
  }

  function formatModeDisplay(mode) {
    const m = String(mode || '').trim().toUpperCase();
    if (m === 'IN') return 'Masuk (IN)';
    if (m === 'OUT') return 'Pulang (OUT)';
    if (m === 'ABSENT') return 'Tidak Hadir';
    return m || '-';
  }

  function formatConfidenceDisplay(conf) {
    if (conf === null || conf === undefined || conf === '') return '-';
    const num = Number(conf);
    if (!Number.isNaN(num)) return `${num}%`;
    return String(conf);
  }

  function computeAutoColWidths(rows, minWidth = 10, maxWidth = 40, skipTopRows = 0) {
    const colCount = Math.max(...rows.map((r) => r.length), 1);
    const widths = [];
    for (let c = 0; c < colCount; c++) {
      let maxLen = minWidth;
      for (let r = skipTopRows; r < rows.length; r++) {
        const val = rows[r] && rows[r][c] != null ? String(rows[r][c]) : '';
        if (val.length + 4 > maxLen) {
          maxLen = val.length + 4;
        }
      }
      widths.push({ wch: Math.min(maxLen, maxWidth) });
    }
    return widths;
  }

  // Indeks cellXfs yang disuntikkan ke xl/styles.xml:
  // 0: Default normal
  // 1: Banner Judul Utama (Navy #004D66, White Bold 13pt, Center)
  // 2: Subjudul Laporan (Teal #007799, White Bold 11pt, Center)
  // 3: Info Periode / Meta (Light Cyan #E0F2FE, Dark Navy Bold 10pt, Center, Thin Bottom Border)
  // 4: Header Tabel (Teal #007799, White Bold 10pt, Center, Wrap, All Borders)
  // 5: Data Putih - Rata Kiri + Border
  // 6: Data Putih - Rata Tengah + Border
  // 7: Data Zebra (#F8FAFC) - Rata Kiri + Border
  // 8: Data Zebra (#F8FAFC) - Rata Tengah + Border
  // 9: Badge Hijau (Tepat Waktu) - #DCFCE7 bg, #166534 bold, Center + Border
  // 10: Badge Merah/Oranye (Terlambat) - #FEE2E2 bg, #991B1B bold, Center + Border
  // 11: Badge Biru (Selesai Bertugas / Info) - #E0F2FE bg, #075985 bold, Center + Border
  // 12: Subheader Ringkasan (#0F172A bg, White Bold 10pt, Left + Border)
  // 13: Label Ringkasan (#F1F5F9 bg, Dark Bold 10pt, Left + Border)
  // 14: Nilai Ringkasan (#FFFFFF bg, #007799 Bold 10pt, Center + Border)
  function buildStyledXml() {
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="8">' +
        '<font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="10"/><color rgb="FF004D66"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="10"/><color rgb="FF166534"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="10"/><color rgb="FF991B1B"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="10"/><color rgb="FF075985"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="10">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF004D66"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF007799"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFE0F2FE"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="3">' +
        '<border><left/><right/><top/><bottom/><diagonal/></border>' +
        '<border>' +
          '<left style="thin"><color rgb="FFCBD5E1"/></left>' +
          '<right style="thin"><color rgb="FFCBD5E1"/></right>' +
          '<top style="thin"><color rgb="FFCBD5E1"/></top>' +
          '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>' +
          '<diagonal/>' +
        '</border>' +
        '<border>' +
          '<left style="thin"><color rgb="FF005A73"/></left>' +
          '<right style="thin"><color rgb="FF005A73"/></right>' +
          '<top style="thin"><color rgb="FF005A73"/></top>' +
          '<bottom style="medium"><color rgb="FF004D66"/></bottom>' +
          '<diagonal/>' +
        '</border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="15">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="4" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="6" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="7" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="4" fillId="8" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="9" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
        '<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return decodeURIComponent(escape(out));
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    const bin = unescape(encodeURIComponent(str));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return arr;
  }

  function injectWorksheetStyles(sheetXml, styleMap, freezeHeaderRow) {
    let xml = sheetXml;

    // Tambahkan freeze pane di bawah baris header (Baris 5 -> A6), kompatibel dengan tabSelected="1" maupun default
    if (freezeHeaderRow) {
      xml = xml.replace(
        /<sheetViews><sheetView([^>]*)\/><\/sheetViews>/,
        `<sheetViews><sheetView$1><pane ySplit="${freezeHeaderRow}" topLeftCell="A${freezeHeaderRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      );
    }

    // Sisipkan atribut s="..." pada setiap sel yang dipetakan
    xml = xml.replace(/<c r="([A-Z]+\d+)"([^>]*)>/g, (full, addr, attrs) => {
      const styleIdx = styleMap[addr];
      if (styleIdx == null) return full;
      const cleanAttrs = attrs.replace(/\s+s="\d+"/, '');
      return `<c r="${addr}" s="${styleIdx}"${cleanAttrs}>`;
    });

    return xml;
  }

  function applyStylesToWorkbookBuffer(rawBuffer, sheetStyleMaps, freezeRow = 5) {
    const inputBytes = rawBuffer instanceof ArrayBuffer ? new Uint8Array(rawBuffer) : rawBuffer;
    const zip = XLSX.CFB.read(inputBytes, { type: 'array' });

    const stylesEntry = XLSX.CFB.find(zip, '/xl/styles.xml');
    if (stylesEntry) {
      const styleBytes = encodeUtf8(buildStyledXml());
      stylesEntry.content = styleBytes;
      stylesEntry.size = styleBytes.length;
    }

    sheetStyleMaps.forEach((styleMap, idx) => {
      const entry = XLSX.CFB.find(zip, `/xl/worksheets/sheet${idx + 1}.xml`);
      if (entry) {
        const xmlStr = decodeUtf8(entry.content);
        const updatedXml = injectWorksheetStyles(xmlStr, styleMap, freezeRow);
        const bytes = encodeUtf8(updatedXml);
        entry.content = bytes;
        entry.size = bytes.length;
      }
    });

    const out = XLSX.CFB.write(zip, { type: 'array', fileType: 'zip' });
    return out instanceof Uint8Array ? out : new Uint8Array(out);
  }

  function buildMainSheet(records, meta) {
    const headers = [
      'No',
      'NIP',
      'Nama Pegawai',
      'Unit / Bidang',
      'Tanggal',
      'Jam Presensi',
      'Tipe Presensi',
      'Status Kehadiran',
      'Akurasi',
      'Jarak GPS (m)'
    ];
    const colCount = headers.length;
    const printTime = new Date().toLocaleString('id-ID', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }) + ' WIB';

    const startLabel = meta.startDate ? formatDateDisplay(meta.startDate) : 'Awal';
    const endLabel = meta.endDate ? formatDateDisplay(meta.endDate) : 'Sekarang';
    const modeLabel = meta.filterMode === 'IN' ? 'Masuk (IN)' : meta.filterMode === 'OUT' ? 'Pulang (OUT)' : 'Semua (IN & OUT)';

    const rows = [
      ['PT PLN (PERSERO) - PUSAT PEMELIHARAAN KETENAGALISTRIKAN (PUSHARLIS)'],
      ['LAPORAN REKAPITULASI PRESENSI BIOMETRIK PEGAWAI (FACE ID)'],
      [`Periode: ${startLabel} s/d ${endLabel}   |   Filter: ${modeLabel}   |   Total Data: ${records.length} Log   |   Dicetak: ${printTime}`],
      [],
      headers
    ];

    const styleMap = {};
    const colsLetters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

    // Styling kop & info banner
    for (let c = 0; c < colCount; c++) {
      styleMap[`${colsLetters[c]}1`] = 1;
      styleMap[`${colsLetters[c]}2`] = 2;
      styleMap[`${colsLetters[c]}3`] = 3;
      styleMap[`${colsLetters[c]}5`] = 4;
    }

    // Isi data presensi (urut rapi berdasarkan tanggal & waktu)
    records.forEach((r, idx) => {
      const rowNum = 6 + idx;
      const isEven = idx % 2 === 1;
      const isAbsentMode = String(r.mode || '').toUpperCase() === 'ABSENT';
      const rawStatus = isAbsentMode && r.note ? `${r.status || '-'} (${r.note})` : (r.status || '-');
      const statusText = sanitizeText(rawStatus);

      rows.push([
        idx + 1,
        sanitizeText(r.nip || '-'),
        sanitizeText(r.name || '-'),
        sanitizeText(r.department || 'PLN PUSHARLIS'),
        formatDateDisplay(r.date),
        isAbsentMode ? '-' : formatTimeDisplay(r.time),
        formatModeDisplay(r.mode),
        statusText,
        isAbsentMode ? '-' : formatConfidenceDisplay(r.confidence),
        typeof r.distanceMeters === 'number' ? `${r.distanceMeters} m` : '-'
      ]);

      // Kolom rata kiri: C (Nama), D (Unit) | Kolom lain rata tengah
      const leftCols = new Set([2, 3]);
      for (let c = 0; c < colCount; c++) {
        const addr = `${colsLetters[c]}${rowNum}`;
        if (c === 7) {
          // Status warna khusus
          if (statusText.toLowerCase().includes('tepat')) {
            styleMap[addr] = 9;
          } else if (statusText.toLowerCase().includes('terlambat')) {
            styleMap[addr] = 10;
          } else {
            styleMap[addr] = 11;
          }
        } else {
          styleMap[addr] = leftCols.has(c) ? (isEven ? 7 : 5) : (isEven ? 8 : 6);
        }
      }
    });

    // Ringkasan bawah tabel
    const totalIn = records.filter((r) => String(r.mode).toUpperCase() === 'IN').length;
    const totalOut = records.filter((r) => String(r.mode).toUpperCase() === 'OUT').length;
    const totalOnTime = records.filter((r) => String(r.mode).toUpperCase() === 'IN' && r.status === 'Tepat Waktu').length;
    const totalLate = records.filter((r) => String(r.mode).toUpperCase() === 'IN' && r.status === 'Terlambat').length;
    const totalAbsentStatus = records.filter((r) => String(r.mode).toUpperCase() === 'ABSENT').length;

    const blankRowNum = 6 + records.length;
    rows.push([]);

    const sumStartRow = blankRowNum + 1;
    rows.push(['RINGKASAN REKAPITULASI PRESENSI', '', '']);
    styleMap[`A${sumStartRow}`] = 12;
    styleMap[`B${sumStartRow}`] = 12;
    styleMap[`C${sumStartRow}`] = 12;

    const summaryItems = [
      ['Total Seluruh Log Presensi', `${records.length} Log`],
      ['Total Presensi Masuk (IN)', `${totalIn} Log`],
      ['Total Presensi Pulang (OUT)', `${totalOut} Log`],
      ['Masuk Tepat Waktu', `${totalOnTime} Log`],
      ['Terlambat Masuk', `${totalLate} Log`],
      ['Tidak Hadir (Izin/Sakit/Cuti/Dinas)', `${totalAbsentStatus} Log`]
    ];

    summaryItems.forEach(([label, val], sIdx) => {
      const rNum = sumStartRow + 1 + sIdx;
      rows.push([label, '', val]);
      styleMap[`A${rNum}`] = 13;
      styleMap[`B${rNum}`] = 13;
      styleMap[`C${rNum}`] = 14;
    });

    const ws = XLSX.utils.aoa_to_sheet(rows);

    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: colCount - 1 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: colCount - 1 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: colCount - 1 } },
      { s: { r: sumStartRow - 1, c: 0 }, e: { r: sumStartRow - 1, c: 2 } },
      ...summaryItems.map((_, sIdx) => ({
        s: { r: sumStartRow + sIdx, c: 0 },
        e: { r: sumStartRow + sIdx, c: 1 }
      }))
    ];

    ws['!autofilter'] = { ref: `A5:J${5 + records.length}` };

    const colWidths = computeAutoColWidths(rows.slice(4, 6 + records.length), 8, 36, 0);
    colWidths[0] = { wch: 6 };   // No
    colWidths[1] = { wch: Math.max(colWidths[1]?.wch || 12, 13) }; // NIP
    colWidths[2] = { wch: Math.max(colWidths[2]?.wch || 22, 24) }; // Nama Pegawai
    colWidths[3] = { wch: Math.max(colWidths[3]?.wch || 20, 22) }; // Unit
    colWidths[4] = { wch: 14 };  // Tanggal
    colWidths[5] = { wch: 16 };  // Jam Presensi
    colWidths[6] = { wch: 16 };  // Tipe Presensi
    colWidths[7] = { wch: 18 };  // Status Kehadiran
    colWidths[8] = { wch: 11 };  // Akurasi
    colWidths[9] = { wch: 14 };  // Jarak GPS (m)
    ws['!cols'] = colWidths;

    const rowHeights = [
      { hpt: 28 },
      { hpt: 22 },
      { hpt: 20 },
      { hpt: 10 },
      { hpt: 26 }
    ];
    for (let i = 0; i < records.length; i++) {
      rowHeights.push({ hpt: 21 });
    }
    ws['!rows'] = rowHeights;

    return { ws, styleMap };
  }

  function buildSummarySheet(records, employees, meta) {
    const headers = [
      'No',
      'NIP',
      'Nama Pegawai',
      'Unit / Bidang',
      'Hadir (IN)',
      'Tepat Waktu',
      'Terlambat',
      'Pulang (OUT)',
      'Tidak Hadir (Izin/Sakit/Cuti/Dinas)',
      'Presensi Terakhir'
    ];
    const colCount = headers.length;
    const colsLetters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

    const map = new Map();
    const getOrCreate = (nip, name, dept) => {
      const key = (nip || name || '').trim().toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          nip: nip || '-',
          name: name || '-',
          department: dept || 'PLN PUSHARLIS',
          inCount: 0,
          onTimeCount: 0,
          lateCount: 0,
          outCount: 0,
          absentStatusCount: 0,
          lastSortKey: '',
          lastSeen: '-'
        });
      }
      return map.get(key);
    };

    if (Array.isArray(employees)) {
      employees.forEach((emp) => {
        getOrCreate(emp.nip, emp.name, emp.department);
      });
    }

    records.forEach((r) => {
      const item = getOrCreate(r.nip, r.name, r.department);
      const mode = String(r.mode || '').toUpperCase();
      if (mode === 'IN') {
        item.inCount++;
        if (r.status === 'Tepat Waktu') item.onTimeCount++;
        if (r.status === 'Terlambat') item.lateCount++;
      } else if (mode === 'OUT') {
        item.outCount++;
      } else if (mode === 'ABSENT') {
        item.absentStatusCount++;
      }
      const sortKey = `${String(r.date || '')}_${String(r.time || '').replace(/\./g, ':')}`;
      if (!item.lastSortKey || sortKey > item.lastSortKey) {
        item.lastSortKey = sortKey;
        item.lastSeen = mode === 'ABSENT'
          ? `${formatDateDisplay(r.date)} (${r.status || 'Tidak Hadir'})`
          : `${formatDateDisplay(r.date)} ${formatTimeDisplay(r.time)}`;
      }
    });

    const summaryRows = Array.from(map.values());
    const startLabel = meta.startDate ? formatDateDisplay(meta.startDate) : 'Awal';
    const endLabel = meta.endDate ? formatDateDisplay(meta.endDate) : 'Sekarang';

    const rows = [
      ['PT PLN (PERSERO) - PUSAT PEMELIHARAAN KETENAGALISTRIKAN (PUSHARLIS)'],
      ['RINGKASAN KEHADIRAN PER PEGAWAI'],
      [`Periode: ${startLabel} s/d ${endLabel}   |   Total Pegawai Tercatat: ${summaryRows.length} Orang`],
      [],
      headers
    ];

    const styleMap = {};
    for (let c = 0; c < colCount; c++) {
      styleMap[`${colsLetters[c]}1`] = 1;
      styleMap[`${colsLetters[c]}2`] = 2;
      styleMap[`${colsLetters[c]}3`] = 3;
      styleMap[`${colsLetters[c]}5`] = 4;
    }

    const leftCols = new Set([2, 3]);
    summaryRows.forEach((item, idx) => {
      const rowNum = 6 + idx;
      const isEven = idx % 2 === 1;
      rows.push([
        idx + 1,
        sanitizeText(item.nip),
        sanitizeText(item.name),
        sanitizeText(item.department),
        item.inCount,
        item.onTimeCount,
        item.lateCount,
        item.outCount,
        item.absentStatusCount,
        item.lastSeen
      ]);
      for (let c = 0; c < colCount; c++) {
        const addr = `${colsLetters[c]}${rowNum}`;
        if (c === 5 && item.onTimeCount > 0) {
          styleMap[addr] = 9;
        } else if (c === 6 && item.lateCount > 0) {
          styleMap[addr] = 10;
        } else {
          styleMap[addr] = leftCols.has(c) ? (isEven ? 7 : 5) : (isEven ? 8 : 6);
        }
      }
    });

    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: colCount - 1 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: colCount - 1 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: colCount - 1 } }
    ];
    ws['!autofilter'] = { ref: `A5:J${5 + summaryRows.length}` };

    const colWidths = computeAutoColWidths(rows.slice(4), 10, 36, 0);
    colWidths[0] = { wch: 6 };
    colWidths[1] = { wch: Math.max(colWidths[1]?.wch || 12, 13) };
    colWidths[2] = { wch: Math.max(colWidths[2]?.wch || 22, 24) };
    colWidths[3] = { wch: Math.max(colWidths[3]?.wch || 20, 22) };
    colWidths[4] = { wch: 13 };
    colWidths[5] = { wch: 14 };
    colWidths[6] = { wch: 13 };
    colWidths[7] = { wch: 14 };
    colWidths[8] = { wch: 24 };
    colWidths[9] = { wch: 26 };
    ws['!cols'] = colWidths;

    const rowHeights = [
      { hpt: 28 },
      { hpt: 22 },
      { hpt: 20 },
      { hpt: 10 },
      { hpt: 26 }
    ];
    for (let i = 0; i < summaryRows.length; i++) {
      rowHeights.push({ hpt: 21 });
    }
    ws['!rows'] = rowHeights;

    return { ws, styleMap };
  }

  function triggerDownload(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }

  function exportAttendanceExcel({ records, employees = [], startDate = '', endDate = '', filterMode = 'ALL', filenamePrefix = 'rekap_presensi_pusharlis' }) {
    if (!Array.isArray(records) || records.length === 0) {
      alert('Belum ada data presensi untuk diekspor!');
      return;
    }

    const sortedRecords = [...records].sort((a, b) => {
      const ka = `${String(a.date || '')}_${String(a.time || '').replace(/\./g, ':')}`;
      const kb = `${String(b.date || '')}_${String(b.time || '').replace(/\./g, ':')}`;
      return kb.localeCompare(ka);
    });

    const baseName = `${filenamePrefix}_${filterMode}_${startDate || 'awal'}_sd_${endDate || 'akhir'}`;

    if (typeof XLSX !== 'undefined') {
      const meta = { startDate, endDate, filterMode };
      const mainSheet = buildMainSheet(sortedRecords, meta);
      const summarySheet = buildSummarySheet(sortedRecords, employees, meta);

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, mainSheet.ws, 'Rekap Presensi');
      XLSX.utils.book_append_sheet(wb, summarySheet.ws, 'Ringkasan Pegawai');

      try {
        const rawBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
        const styledBuf = applyStylesToWorkbookBuffer(rawBuf, [mainSheet.styleMap, summarySheet.styleMap], 5);
        const blob = new Blob([styledBuf], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        triggerDownload(blob, `${baseName}.xlsx`);
        return;
      } catch (err) {
        console.warn('Styled XLSX fallback ke standard XLSX:', err);
        XLSX.writeFile(wb, `${baseName}.xlsx`);
        return;
      }
    }

    // Fallback CSV rapi dengan sep=; agar Excel Indonesia otomatis memisahkan kolom
    const headers = ['No', 'NIP', 'Nama Pegawai', 'Unit / Bidang', 'Tanggal', 'Jam Presensi', 'Tipe Presensi', 'Status Kehadiran', 'Akurasi'];
    const csvCell = (value) => `"${sanitizeText(value).replace(/"/g, '""')}"`;
    const rows = sortedRecords.map((r, idx) => [
      idx + 1,
      r.nip || '-',
      r.name || '-',
      r.department || 'PLN PUSHARLIS',
      formatDateDisplay(r.date),
      formatTimeDisplay(r.time),
      formatModeDisplay(r.mode),
      r.status || '-',
      formatConfidenceDisplay(r.confidence)
    ].map(csvCell).join(';'));

    const csvContent = '\uFEFFsep=;\r\n' + [headers.map(csvCell).join(';'), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
    triggerDownload(blob, `${baseName}.csv`);
  }

  global.PLNExcelExport = {
    exportAttendanceExcel,
    buildMainSheet,
    buildSummarySheet,
    applyStylesToWorkbookBuffer
  };
})(typeof window !== 'undefined' ? window : globalThis);
