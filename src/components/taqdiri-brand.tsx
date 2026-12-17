import { useLanguage } from "@/lib/i18n";

export function TaqdiriBrand({ hero = false }: { hero?: boolean }) {
  const { t, language } = useLanguage();
  const size = hero ? 64 : 38;
  return (
    <span className="inline-flex items-center gap-3 text-start">
      <img src="/favicon.svg" alt="" width={size} height={size} className="shrink-0" />
      <span>
        <span
          className={`block font-extrabold leading-tight text-[#C8EEE4] ${
            hero ? "text-4xl" : "text-lg"
          } ${language === "en" ? "uppercase tracking-[0.09em]" : ""}`}
        >
          {t("nav.brand", "تقديري")}
        </span>
        {hero ? (
          <span
            aria-hidden="true"
            lang={language === "ar" ? "en" : "ar"}
            className="mt-1 block text-sm font-bold text-[#EDBA69] [&:lang(en)]:tracking-[0.24em]"
          >
            {t("auth.secondaryBrand", "TAQDIRI")}
          </span>
        ) : (
          <span className="block text-[11px] font-medium leading-4 text-muted-foreground">
            {t("nav.subtitle", "تسعير المقاولات وإدارة المناقصات")}
          </span>
        )}
      </span>
    </span>
  );
}
