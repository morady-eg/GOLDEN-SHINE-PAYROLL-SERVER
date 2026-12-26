// The server decides what a money row is called. The app prints `label_ar` and groups rows by
// `group`; it never matches an English enum to pick Arabic text, so renaming a type later changes
// nothing on the phone. The words are the owner's own (spec, 16 December): "مصاريف" not "سلفة",
// "الجزاءات" not "العقوبات", extra shifts are "التطبيقات", and a lateness charge is a "خصم تأخير"
// that stays inside the penalties group.
type Label={label_ar:string;group:string};
const EARNINGS:Record<string,Label>={
 extra_shift:{label_ar:"تطبيقات",group:"extra_shifts"},
 bonus:{label_ar:"مكافأة",group:"bonuses"},
};
const DEDUCTIONS:Record<string,Label>={
 expense:{label_ar:"مصاريف",group:"expenses"},
 penalty:{label_ar:"جزاء",group:"penalties"},
 lateness:{label_ar:"خصم تأخير",group:"penalties"},
};
const UNKNOWN:Label={label_ar:"",group:""};
// An unknown type is not guessed into Arabic: it comes back empty and the caller keeps the raw value
// next to it, so a new type shows up as its own name instead of borrowing someone else's label.
export function earningLabel(type:string):Label{
 const hit=EARNINGS[type];
 return hit?{...hit}:{...UNKNOWN};
}
export function deductionLabel(category:string):Label{
 const hit=DEDUCTIONS[category];
 return hit?{...hit}:{...UNKNOWN};
}

const STATUSES:Record<string,string>={
 pending_supervisor:"بانتظار المشرف",
 pending_ops:"بانتظار الأوبس",
 approved:"معتمد",
 applied:"متطبق",
 ready:"جاهز",
 blocked:"موقوف",
 rejected:"مرفوض",
 cancelled:"ملغي",
};
// The app prints the status text; it never shows an English state name to an employee.
export function statusLabel(status:string):string{
 return STATUSES[status]??"";
}
