import { useLanguage } from "@/lib/i18n";

export function TaqdiriBrand({ hero = false }: { hero?: boolean }) {
  const { t, language } = useLanguage();
  const size = hero ? 64 : 38;
  return (
    <span className="inline-flex items-center gap-3 text-start">
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className="inline-flex shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/20"
      >
        <svg
          width={Math.round(size * 0.62)}
          height={Math.round(size * 0.62)}
          viewBox="0 0 48 48"
          fill="none"
        >
          <path
            fill="currentColor"
            fillOpacity="0.95"
            d="M7 14L13 17V27L24 32.5L35 27V17L41 14V31L24 39.5L7 31Z"
          />
          <path
            fill="currentColor"
            fillOpacity="0.72"
            d="M19 9L23 13L19 17L15 13Z M29 9L33 13L29 17L25 13Z"
          />
        </svg>
      </span>
      <span>
        <span
          className={`block font-extrabold leading-tight text-foreground ${
            hero ? "text-4xl" : "text-lg"
          } ${language === "en" ? "uppercase tracking-[0.09em]" : ""}`}
        >
          {t("nav.brand", "تقديري")}
        </span>
        {hero ? (
          <span
            aria-hidden="true"
            lang={language === "ar" ? "en" : "ar"}
            className="mt-1 block text-sm font-bold text-primary dark:text-blue-400 [&:lang(en)]:tracking-[0.24em]"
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
