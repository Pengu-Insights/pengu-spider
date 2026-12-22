/**
 * Pixel widths of search result titles and descriptions.
 *
 * Per-character widths fitted (ridge regression towards an Arial prior) to widths measured by another crawler on about
 * 320 titles and 310 descriptions. In 5-fold cross-validation the mean error was under 0.2 px. Characters not seen in
 * the fit fall back to Arial (letters) or a class average (punctuation), so text in other scripts is an estimate.
 */

const TITLE: Record<string, number> = {"0":11.09,"1":11.17,"2":11.3,"3":11.08,"4":11.13,"5":11.19,"6":11.31,"7":11.22,"8":11.05,"9":10.98," ":4.73,"$":11.35,"%":15.16,"(":7.22,")":7.22,"+":11.17,",":3.99,"-":5.54,".":5.64,"/":8,":":4.79,"?":9.93,"A":12.8,"B":12.86,"C":12.81,"D":12.88,"E":11.23,"F":11.15,"G":13.42,"H":14.6,"I":5.68,"J":10.54,"K":12.89,"L":10.44,"M":17.73,"N":14.56,"O":13.74,"P":12.77,"Q":13.76,"R":12.15,"S":12.05,"T":12.12,"U":12.64,"V":12.96,"W":17.61,"X":12.76,"Y":12.15,"_":8.42,"a":11.2,"b":11.12,"c":10.4,"d":11.21,"e":10.42,"f":7.15,"g":11.2,"h":11.19,"i":4.81,"j":4.59,"k":10.38,"l":4.83,"m":17.59,"n":11.24,"o":11.18,"p":11.16,"q":11.03,"r":6.45,"s":10.37,"t":6.42,"u":11.18,"v":9.5,"w":15.25,"x":9.67,"y":9.55,"z":9.74,"|":4.8,"á":11.46,"é":10.83,"í":5.33,"ñ":11.13,"ó":11};

const DESCRIPTION: Record<string, number> = {"0":8.02,"1":8.12,"2":7.95,"3":7.98,"4":7.91,"5":7.91,"6":8.13,"7":8.06,"8":7.98,"9":8.02," ":3.22,"#":7.77,"$":7.92,"%":10.53,"'":2.97,"(":4.62,")":4.62,"+":7.85,",":3.18,"-":4.02,".":4.04,"/":5.69,":":3.34,";":3.3,"?":6.89,"A":9.62,"B":8.91,"C":9.55,"D":9.54,"E":8,"F":8.01,"G":9.59,"H":10.22,"I":3.97,"J":7.25,"K":9.04,"L":8,"M":12.57,"N":10.35,"O":9.6,"P":8.9,"Q":10.21,"R":8.71,"S":8.81,"T":8.85,"U":9.63,"V":8.78,"W":12.83,"X":9.6,"Y":8.87,"_":5.95,"a":7.98,"b":7.97,"c":7.21,"d":8,"e":7.99,"f":4.79,"g":7.99,"h":7.99,"i":3.19,"j":3.06,"k":7.12,"l":3.2,"m":12.77,"n":8.02,"o":8,"p":8.02,"q":8.16,"r":4.81,"s":7.19,"t":4.8,"u":7.94,"v":7.21,"w":11.2,"x":7.2,"y":7.24,"z":7.4,"á":8.16,"é":7.84,"í":3.37,"ñ":7.84,"ó":7.85,"ú":7.93};

/** Arial advance widths (1/1000 em), the prior for letters the fit never saw. Unseen punctuation gets the class average. */
const ARIAL: Record<string, number> = {"0":556,"1":556,"2":556,"3":556,"4":556,"5":556,"6":556,"7":556,"8":556,"9":556," ":278,"!":278,"\"":355,"#":556,"$":556,"%":889,"&":667,"'":191,"(":333,")":333,"*":389,"+":584,",":278,"-":333,".":278,"/":278,":":278,";":278,"<":584,"=":584,">":584,"?":556,"@":1015,"[":278,"\\":278,"]":278,"^":469,"_":556,"`":333,"{":334,"|":260,"}":334,"~":584,"A":667,"B":667,"C":722,"D":722,"E":667,"F":611,"G":778,"H":722,"I":278,"J":500,"K":667,"L":556,"M":833,"N":722,"O":778,"P":667,"Q":778,"R":722,"S":667,"T":611,"U":722,"V":667,"W":944,"X":667,"Y":667,"Z":611,"a":556,"b":556,"c":500,"d":556,"e":556,"f":278,"g":556,"h":556,"i":222,"j":222,"k":500,"l":222,"m":833,"n":556,"o":556,"p":556,"q":556,"r":333,"s":500,"t":278,"u":556,"v":500,"w":722,"x":500,"y":500,"z":500,"€":556};
const PX_PER_EM = 20;

function classAverage(table: Record<string, number>, test: (c: string) => boolean, fallback: number): number {
  const v = Object.entries(table).filter(([c]) => test(c)).map(([, w]) => w);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : fallback;
}

function makeMeasure(table: Record<string, number>, scale: number) {
  const upper = classAverage(table, (c) => /\p{Lu}/u.test(c), 12.5 * scale);
  const lower = classAverage(table, (c) => /\p{Ll}/u.test(c), 10.2 * scale);
  const digit = classAverage(table, (c) => /\d/.test(c), 11.1 * scale);
  const punct = classAverage(table, (c) => /[^\p{L}\p{N}\s]/u.test(c), 5.6 * scale);
  const width = (ch: string): number => {
    const known = table[ch];
    if (known !== undefined) return known;
    if (ARIAL[ch] !== undefined) return (ARIAL[ch] / 1000) * PX_PER_EM * scale;
    if (/\p{Lu}/u.test(ch)) return upper;
    if (/\p{Ll}/u.test(ch)) return lower;
    if (/\d/.test(ch)) return digit;
    if (/\s/.test(ch)) return table[" "] ?? 4.6 * scale;
    if (/[\u3000-\u9fff\uac00-\ud7af]/.test(ch)) return upper * 1.5;
    return punct;
  };
  const measure = (text: string): number => {
    let w = 0;
    for (const ch of text) w += width(ch);
    return Math.round(w);
  };
  return Object.assign(measure, { width });
}

export const titlePixelWidth = makeMeasure(TITLE, 1);
export const descriptionPixelWidth = makeMeasure(DESCRIPTION, 0.7);

/** The tables themselves. */
export const TABLES = { TITLE, DESCRIPTION };
