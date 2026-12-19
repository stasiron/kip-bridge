/**
 * Fun facts for the winner. The console sends only a number (ClientEndOfGameFactCommandMessage
 * FactNumber) to the winner's phone; the text lives on the phone. Android picks
 * factoids[abs(FactNumber) % size] (EndOfGameFactFragment); this list is written for this project
 * in Polish and works the same way.
 */
export const FACTOIDS: readonly string[] = [
  "Ośmiornica ma trzy serca i niebieską krew.",
  "Miód prawie się nie psuje: w egipskich grobowcach znaleziono miód sprzed tysięcy lat.",
  "Botanicznie banan jest jagodą, a truskawka nie.",
  "Na Wenus doba trwa dłużej niż cały rok: planeta obraca się wolniej, niż okrąża Słońce.",
  "Wenus obraca się w drugą stronę niż Ziemia, więc Słońce wschodzi tam na zachodzie.",
  "Latem wieża Eiffla jest o kilkanaście centymetrów wyższa, bo nagrzane żelazo się rozszerza.",
  "Kleopatra żyła bliżej czasów lądowania na Księżycu niż budowy Wielkiej Piramidy w Gizie.",
  "Rekiny pływały w morzach, zanim na Ziemi wyrosły pierwsze drzewa.",
  "Serce krewetki znajduje się w jej głowie.",
  "Wombaty robią kupy w kształcie kostek.",
  "Wojna brytyjsko-zanzibarska z 1896 roku trwała około 40 minut. To najkrótsza znana wojna.",
  "Narodowym zwierzęciem Szkocji jest jednorożec.",
  "Mrówki nie mają płuc: oddychają małymi otworami w bokach ciała.",
  "W kosmosie astronauci rosną o kilka centymetrów, bo ich kręgosłup się rozprostowuje.",
  "Koale mają odciski palców bardzo podobne do ludzkich.",
  "Maria Skłodowska-Curie jako jedyna dostała Nagrodę Nobla z dwóch różnych nauk przyrodniczych: fizyki i chemii.",
  "Mikołaj Kopernik był też lekarzem i ekonomistą: opisał, że gorszy pieniądz wypiera z obiegu lepszy.",
  "W kopalni soli w Wieliczce jest cała kaplica wyrzeźbiona w soli, z żyrandolami z kryształów soli.",
  "Jowisz ma ponad 90 znanych księżyców.",
  "Światło ze Słońca leci do Ziemi około 8 minut.",
  "Diament i grafit z ołówka to ten sam pierwiastek: węgiel.",
  "Koty nie czują smaku słodkiego.",
  "Żyrafa ma w szyi tyle samo kręgów co człowiek: siedem.",
  "Kolibry potrafią latać do tyłu.",
  "Oko strusia jest większe niż jego mózg.",
  "Dorosłe słonie nie potrafią skakać.",
  "Czerwona krwinka żyje około 120 dni.",
  "Mount Everest wciąż rośnie, o kilka milimetrów rocznie.",
  "Pluton od odkrycia w 1930 roku do 2006 roku, gdy przestał być planetą, nie okrążył Słońca ani razu.",
  "W XIX wieku ketchup sprzedawano w aptekach jako lekarstwo.",
  "Alfabet hawajski ma tylko 13 liter.",
  "Księżyc oddala się od Ziemi o około 4 centymetry rocznie.",
  "Statua Wolności była kiedyś koloru miedzi. Zielona stała się z czasem, od pogody.",
  "Pszczoła przez całe życie robi mniej więcej jedną dwunastą łyżeczki miodu.",
  "Gdyby rozciągnąć wszystkie naczynia krwionośne człowieka, owinęłyby Ziemię ponad dwa razy.",
  "Neptun został odkryty dzięki obliczeniom, zanim ktokolwiek zobaczył go przez teleskop.",
  "Woda w Morzu Martwym jest tak słona, że człowiek unosi się na niej bez pływania.",
  "Rok na Merkurym trwa tylko 88 ziemskich dni.",
];

export function factFor(factNumber: unknown): string {
  const n = Math.abs(Math.trunc(Number(factNumber)));
  return FACTOIDS[Number.isFinite(n) ? n % FACTOIDS.length : 0];
}
