/**
 * Dividendes du gérant majoritaire soumis aux cotisations sociales (CSS art. L. 131-6) :
 * dans une SARL, EURL, SELARL ou SELURL à l'IS dont le gérant relève des travailleurs
 * indépendants, la fraction des dividendes qui lui revient au-delà de 10 % du capital
 * social, des primes d'émission et des sommes versées en compte courant (appréciés à
 * la clôture de l'exercice précédant la distribution) entre dans son revenu brut.
 *
 * Hypothèses : la part du gérant dans les dividendes, le capital et les comptes
 * courants est la part du capital saisie dans les paramètres TNS (100 % par défaut) ;
 * pas de primes d'émission saisies dans l'app.
 */
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n } from "@/lib/finance/utils";
import { calcApportsCumulatifs } from "@/lib/finance/calculs/bilan";
import { seriesDividendes } from "@/lib/finance/calculs/divers-bilan";
import type { ScenarioCalendar } from "@/lib/finance/pipeline/calendar";

const FORMES_GERANCE_TNS = ["SARL", "EURL", "SELARL", "SELURL"];

export function estGeranceMajoritaireTNS(data: Pick<ScenarioFinData, "scenario" | "isIS" | "dirigeants">): boolean {
  const forme = String(data.scenario?.parametres?.formeJuridique ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  return data.isIS && FORMES_GERANCE_TNS.includes(forme) && data.dirigeants.some((d) => d.actif !== false);
}

export function dividendesSoumisCotisationsTNS(
  data: ScenarioFinData,
  calendar: Pick<ScenarioCalendar, "dateDebut" | "dureesMois" | "exBorne1" | "exBorne2" | "dateToSlot">,
): { N: number; N1: number; N2: number } {
  const zero = { N: 0, N1: 0, N2: 0 };
  if (!estGeranceMajoritaireTNS(data) || (data.dividendes ?? []).length === 0) return zero;
  const part = Math.min(100, Math.max(0, n(data.scenario?.parametres?.tnsPartCapitalGerants ?? 100))) / 100;
  if (part === 0) return zero;
  const dividendes = seriesDividendes(data.dividendes, calendar.dureesMois, (d) => calendar.dateToSlot(d)).parExercice;
  // Capital et comptes courants à la clôture de l'exercice précédant chaque distribution
  const { apportsCapital, apportsCC } = calcApportsCumulatifs(data, calendar.dateDebut, calendar.exBorne1, calendar.exBorne2);
  const soumis = (yk: "y1" | "y2" | "y3") =>
    Math.max(0, dividendes[yk] * part - 0.1 * (apportsCapital[yk] + apportsCC[yk]) * part);
  return { N: soumis("y1"), N1: soumis("y2"), N2: soumis("y3") };
}
