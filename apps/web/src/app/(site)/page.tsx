import { AppBackdrop, Badge, Button, Card } from "@monorise-team/ui";
import { Building2, Landmark, PiggyBank, Receipt, ShieldCheck } from "lucide-react";

const APP_URL = process.env.FYNRAFINANCE_APP_URL ?? "https://fynrafinance.monorise.studio";

const HIGHLIGHTS = [
  {
    icon: <Receipt />,
    title: "Wydatki z dokumentem",
    body: "Zdjęcie faktury albo paragonu, kwoty netto, VAT i brutto, waluta z kursem NBP, kategoria i jednostka. Kierownik akceptuje, księgowość rozlicza.",
  },
  {
    icon: <PiggyBank />,
    title: "Budżety jednostek",
    body: "Budżety oddziałów i zespołów według kategorii na miesiąc, kwartał albo rok, z planem a wykonaniem i ostrzeżeniem przed przekroczeniem.",
  },
  {
    icon: <Building2 />,
    title: "Raporty według struktury firmy",
    body: "Koszty, przychody i wynik każdej jednostki ze struktury firmy w MonoriseCore oraz eksport dla biura rachunkowego.",
  },
  {
    icon: <ShieldCheck />,
    title: "Dostęp według jednostek",
    body: "Kierownik widzi tylko swoje jednostki, nikt nie akceptuje własnego wydatku, a dokumenty zostają przez wymagany okres.",
  },
];

export default function ProductPage() {
  return (
    <>
      <AppBackdrop />
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-6">
        <a href="/" className="flex items-center gap-2 text-sm font-semibold tracking-wide uppercase">
          <span className="mr-glow flex size-8 items-center justify-center rounded-xl bg-accent text-accent-fg">
            <Landmark className="size-4" aria-hidden />
          </span>
          FynraFinance
        </a>
        <Button asChild variant="primary" size="md" className="rounded-full">
          <a href={APP_URL}>Otwórz FynraFinance</a>
        </Button>
      </header>

      <main id="main" className="mx-auto flex max-w-5xl flex-col gap-16 px-6 pt-10 pb-20">
        <section className="mr-enter flex max-w-2xl flex-col gap-5">
          <Badge tone="accent" className="w-fit px-2.5">
            W budowie · Etap 0
          </Badge>
          <h1 className="font-display text-4xl leading-tight font-semibold tracking-tight sm:text-5xl">
            Finanse firmy w przeglądarce, po polsku
          </h1>
          <p className="text-lg leading-relaxed text-text-secondary">
            FynraFinance zbiera wydatki z dokumentami, przychody i budżety oddziałów i zespołów ze struktury firmy w
            MonoriseCore. Pracownicy sami dodają wydatki, kierownicy je akceptują, a księgowość rozlicza. Jedno konto
            Monorise.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button asChild variant="primary" size="lg" className="rounded-full">
              <a href={APP_URL}>Przejdź do aplikacji</a>
            </Button>
          </div>
        </section>

        <section aria-labelledby="mozliwosci-tytul" className="flex flex-col gap-5">
          <h2 id="mozliwosci-tytul" className="font-display text-2xl font-semibold">
            Dla księgowości, kierowników i pracowników
          </h2>
          <div className="grid gap-card sm:grid-cols-2">
            {HIGHLIGHTS.map((item) => (
              <Card key={item.title} surface="reading" className="flex flex-col gap-3 p-6">
                <span className="flex size-10 items-center justify-center rounded-xl bg-accent-light text-accent [&_svg]:size-5">
                  {item.icon}
                </span>
                <h3 className="text-base font-semibold">{item.title}</h3>
                <p className="text-sm leading-relaxed text-text-secondary">{item.body}</p>
              </Card>
            ))}
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-5xl flex-col gap-2 px-6 pb-10 text-sm text-text-tertiary sm:flex-row sm:justify-between">
        <span>© {new Date().getFullYear()} Monorise. FynraFinance jest produktem Monorise.</span>
        <a href="https://monorise.studio" className="hover:text-text-primary">
          monorise.studio
        </a>
      </footer>
    </>
  );
}
