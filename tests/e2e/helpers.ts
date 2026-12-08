import { createHash } from 'node:crypto'
import { TERMS_VERSION } from '../../utils/legal'
import { DEFAULT_REGISTRATION_FORM_DEFINITION } from '../../utils/registrationForms'
import { expect, test as base, type BrowserContext, type Locator, type Page } from '@playwright/test'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { JWT_SECRET } from '../integration/constants'
import { E2E_PASSWORD, E2E_USERS, PARCOURS } from './constants'
import { escapeRegExp } from '../regexp'
import { labelled } from '../sessionLabel'
import { sessionDayKey } from '../../utils/sessionLabels'
import type { UserRole } from '~/generated/prisma/enums'
import { withFicheValues } from '../fiche'

// Tests des parcours : `otherPage()` ouvre un navigateur à part (autre personne, autre appareil), fermé à la fin du test
export const test = base.extend<{ otherPage: () => Promise<Page> }>({
  otherPage: async ({ browser }, use) => {
    const contexts: BrowserContext[] = []
    await use(async () => {
      const context = await browser.newContext()
      contexts.push(context)
      return await context.newPage()
    })
    await Promise.all(contexts.map((context) => context.close()))
  }
})

export async function login(page: Page, email: string, password = E2E_PASSWORD) {
  await page.goto('/')
  // Attendre l'hydratation : avant, le clic soumettrait le formulaire nativement
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Mot de passe').fill(password)
  await page.getByRole('button', { name: 'Se connecter' }).click()
}

export async function expectLoggedIn(page: Page) {
  await expect(page.locator('header')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeHidden()
}

export async function openUserMenu(page: Page) {
  await page.locator('header [aria-haspopup="menu"]').click()
}

// Nombre d'enregistrements dans la base hors ligne (0 si elle n'existe pas ou a été recréée vide)
export async function offlineRecordCount(page: Page) {
  return await page.evaluate(() => new Promise<number>((resolve) => {
    const request = indexedDB.open('limbus-db')
    request.onsuccess = () => {
      const db = request.result
      const stores = [...db.objectStoreNames]
      if (!stores.length) { db.close(); resolve(0); return }
      const tx = db.transaction(stores)
      let total = 0
      for (const store of stores) {
        const count = tx.objectStore(store).count()
        count.onsuccess = () => { total += count.result }
      }
      tx.oncomplete = () => { db.close(); resolve(total) }
    }
  }))
}

export type TestPrisma = ReturnType<typeof import('../integration/db').createTestPrisma>

// Jeu commun des parcours (ADR-0037) : ses personnages et participants, par nom
export async function parcoursGame(prisma: TestPrisma) {
  const game = await prisma.game.findUniqueOrThrow({
    where: { slug: PARCOURS.gameSlug },
    include: { characters: true, participantLinks: { include: { participant: true } } }
  })
  const character = (name: string) => game.characters.find((item) => item.name === name)!
  // Nom tenu par le lien au jeu (ADR-0086, US-242)
  const participant = (name: string) => ({ ...game.participantLinks.find((link) => link.name === name)!.participant, name })
  return { game, character, participant }
}

// Nom propre à une tentative : une relance en CI (retries) ne retombe pas sur les données de la précédente, et deux
// tests lancés à la même milliseconde (navigateurs en parallèle, --repeat-each) ne prennent pas le même nom
export function uniqueName(base: string) {
  return `${base} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

// Nom de personne unique, en lettres seulement : un nom de personne refuse les chiffres (SPEC-023, R1)
export function uniquePersonName(base: string) {
  return uniqueName(base).replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)]!)
}

// Message affiché sous le champ de ce libellé (UFormField, SPEC-023 R11)
// Repère posé sur la page : un rechargement l'efface (US-254, US-255)
export async function markPage(page: Page) {
  await page.evaluate(() => { (window as unknown as { sansRechargement: boolean }).sansRechargement = true })
}

export async function notReloaded(page: Page) {
  return await page.evaluate(() => (window as unknown as { sansRechargement?: boolean }).sansRechargement === true)
}

export function fieldError(page: Page, label: string, message: string) {
  return page.locator('[data-slot="root"]').filter({ has: page.getByLabel(label, { exact: true }) }).getByText(message)
}

// Le plus petit bloc de la page Inscriptions qui porte à la fois le titre du jeu et le bouton donné
// Bloc d'un jeu sur la page Inscriptions, dont le titre est un titre de niveau 2. Jamais un bloc qui contient aussi le
// titre d'un autre jeu : tant que le bouton n'est pas affiché (sessions encore en lecture), on attend, au lieu de
// prendre la liste de tous les jeux, où un autre jeu peut avoir le même texte
export function gamePanel(page: Page, title: string, button: string | RegExp) {
  const otherGame = page.getByRole('heading', { level: 2 }).filter({ hasNotText: new RegExp(`^\\s*${escapeRegExp(title)}\\s*$`) })
  return blockWith(page, page.getByRole('heading', { name: title, exact: true }), button, otherGame)
}

// Le plus petit bloc qui contient à la fois l'élément donné (titre, lien) et le bouton donné : une carte, un panneau.
// `hasNot` écarte les blocs trop larges, qui contiennent aussi un élément d'un autre bloc
export function blockWith(page: Page, has: Locator, button: string | RegExp, hasNot?: Locator) {
  const blocks = page.locator('div')
    .filter({ has })
    .filter({ has: page.getByRole('button', { name: button }) })
  return (hasNot ? blocks.filter({ hasNot }) : blocks).last()
}

// Compte propre au test, confirmé, aux conditions acceptées et au mot de passe des tests : ses changements ne touchent pas
// les comptes partagés
export async function testUser(prisma: TestPrisma, base: string, role: UserRole = 'user') {
  const name = uniquePersonName(base)
  const email = `${slugOf(name)}@example.test`
  const password = await bcrypt.hash(E2E_PASSWORD, 4)
  const user = await prisma.user.create({ data: { email, name, password, role, termsAcceptedVersion: TERMS_VERSION, emailConfirmedAt: new Date() } })
  return { user, email, name }
}

export function slugOf(name: string) {
  return name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-')
}

// Session du jeu commun, propre au test, avec son casting : [personnage, participant]
export async function parcoursSession(prisma: TestPrisma, base: string, cast: Array<[string, string]> = []) {
  const { game, character, participant } = await parcoursGame(prisma)
  // Une session n'a pas de nom (SPEC-021) : `base` ne sert plus qu'à lire le test
  void base
  const created = await prisma.session.create({
    data: {
      slug: sessionSlug(game.slug, null),
      gameId: game.id,
      participants: { create: cast.map(([, person]) => ({ participantId: participant(person).id, role: 'participant' })) },
      assignments: { create: cast.map(([characterName, person]) => ({ characterId: character(characterName).id, participantId: participant(person).id })) }
    }
  })
  return { session: await labelled(prisma, created), game, character, participant }
}

// Participant du jeu commun, propre au test : les emails qu'il reçoit ne se mêlent pas à ceux des tests voisins,
// qui tournent en parallèle
export async function parcoursPerson(prisma: TestPrisma, base: string) {
  const { game } = await parcoursGame(prisma)
  const name = uniquePersonName(base)
  const email = `${slugOf(name)}@example.test`
  await withFicheValues(prisma.participant.create({ data: { slug: slugOf(name), email, gameLinks: { create: { gameId: game.id , name: name } } } }), { name: name })
  return { name, email }
}

// Choisit une option dans un USelect (bouton « combobox » de Nuxt UI)
export async function choose(page: Page, combobox: Locator, option: string | RegExp) {
  await combobox.click()
  await page.getByRole('option', { name: option }).click()
}

// Session ouverte directement par cookie, sans passer par l'écran de connexion : les tests des parcours ne
// consomment pas la limite de tentatives de connexion par email (l'écran a ses propres tests, auth.spec.ts)
export async function signIn(page: Page, prisma: TestPrisma, email: string) {
  // Conditions déjà acceptées (US-111) : l'écran d'acceptation a son propre test (legal.spec.ts)
  const user = await prisma.user.update({ where: { email }, data: { termsAcceptedVersion: TERMS_VERSION }, select: { id: true, sessionVersion: true } })
  const token = jwt.sign({ id: user.id, v: user.sessionVersion }, JWT_SECRET, { expiresIn: '1h' })
  await page.context().addCookies([{ name: '__Host-limbus_token', value: token, domain: new URL(test.info().project.use.baseURL!).hostname, path: '/', httpOnly: true, secure: true, sameSite: 'Lax' }])
  await page.goto('/')
  await expectLoggedIn(page)
}

// Jeu propre au test, de l'organisatrice des parcours (US-198) ; `published: false` en fait un jeu archivé (ADR-0027)
export async function orgaGame(prisma: TestPrisma, base: string, data: { published?: boolean, publicPage?: boolean } = {}) {
  const owner = await prisma.user.findUniqueOrThrow({ where: { email: E2E_USERS.orga } })
  const title = uniqueName(base)
  return await prisma.game.create({ data: { title, slug: slugOf(title), description: '', ownerId: owner.id, ...data } })
}

// Textes affichés successifs d'un élément, relevés à chaque changement : pour vérifier un affichage passager. innerText
// sépare les blocs par un saut de ligne, là où textContent collerait un titre finissant par un chiffre au compteur suivant
export async function recordTexts(locator: Locator) {
  await locator.evaluate((element) => {
    const seen: string[] = []
    Object.assign(element, { __texts: seen })
    new MutationObserver(() => seen.push((element as HTMLElement).innerText)).observe(element, { childList: true, subtree: true, characterData: true })
  })
  return () => locator.evaluate((element) => (element as unknown as { __texts: string[] }).__texts)
}

// Avancement d'un téléchargement pour le hors ligne (SPEC-019, R11) : une préparation sans chiffre, puis un total qui
// ne change plus et que le dernier élément gardé atteint
export function expectSteadyDownloadTotal(texts: string[]) {
  expect(texts.some((text) => text.includes('Préparation du téléchargement…'))).toBe(true)
  const counts = texts.flatMap((text) => {
    const match = /(\d+) \/ (\d+) éléments gardés/.exec(text)
    return match ? [{ done: Number(match[1]), total: Number(match[2]) }] : []
  })
  expect(counts.length).toBeGreaterThan(1)
  expect(new Set(counts.map((count) => count.total)).size).toBe(1)
  expect(counts.at(-1)?.done).toBe(counts[0]?.total)
}

// Carte cliquable d'une liste, par son titre ; celui d'un objet en plusieurs exemplaires finit par sa quantité (« × 3 »)
export function cardByTitle(page: Page, title: string) {
  return page.locator('[role="link"]').filter({ has: page.getByRole('heading', { name: new RegExp(`^${escapeRegExp(title)}( × \\d+)?$`) }) })
}

// Session d'un jeu propre au test (US-199)
export async function orgaSession(prisma: TestPrisma, gameId: string, base: string, data: { date?: Date, status?: 'scheduled' | 'postponed' | 'cancelled' | 'completed', locationId?: string } = {}) {
  // Une session n'a pas de nom (SPEC-021) : `base` ne sert plus qu'à lire le test
  void base
  const { slug: gameSlug } = await prisma.game.findUniqueOrThrow({ where: { id: gameId }, select: { slug: true } })
  const created = await prisma.session.create({ data: { slug: sessionSlug(gameSlug, data.date ?? null), gameId, ...data } })
  return await labelled(prisma, created)
}

// Date propre à un test (SPEC-021) : une session n'a pas de nom, et deux sessions sans date se lisent pareil d'un jeu à
// l'autre ; une année tirée au hasard, loin dans le futur, lui donne un libellé que les autres tests n'ont pas
export function uniqueDate(month = 3, day = 14) {
  return new Date(Date.UTC(2400 + Math.floor(Math.random() * 7000), month - 1, day, 12))
}

// Adresse d'une session comme le serveur la fait (jeu et jour), avec un suffixe propre au test : le serveur ne la
// recalcule pas, puisqu'elle correspond déjà à la date (SPEC-021, R5)
export function sessionSlug(gameSlug: string, date: Date | null) {
  return `${slugOf(`${gameSlug} ${sessionDayKey(date) ?? 'sans date'}`)}-${Date.now()}${Math.floor(Math.random() * 1000)}`
}

// Une session n'a pas de nom (SPEC-021) : son libellé, calculé comme le serveur avec les autres sessions du jeu, est
// celui que l'écran affichera
export { labelled } from '../sessionLabel'

// Personne liée au jeu donné (US-199). Sans `emailPrefix`, elle n'a pas d'email et aucun envoi ne lui part ; avec, son
// adresse lui est propre (un préfixe « refuse » la fait rejeter par le serveur d'emails de test)
export async function gamePerson(prisma: TestPrisma, gameId: string, base: string, emailPrefix?: string) {
  const name = uniquePersonName(base)
  const email = emailPrefix === undefined ? undefined : `${emailPrefix}${slugOf(name)}@example.test`
  // Nom tenu par le jeu (ADR-0086)
  return await withFicheValues(prisma.participant.create({ data: { slug: slugOf(name), email, gameLinks: { create: { gameId, name } } } }), { name: name })
}

// Personnage du jeu donné (US-199)
export async function gameCharacter(prisma: TestPrisma, gameId: string, base: string, data: { type?: 'pj' | 'pnj', excludeFromTrombinoscope?: boolean, sheetReadyToSend?: boolean } = {}) {
  const name = uniqueName(base)
  return await prisma.character.create({ data: { name, slug: slugOf(name), gameId, ...data } })
}

// Session castée du jeu donné : chaque personne joue son personnage, avec le rôle « participant » (US-199)
export async function castSession(prisma: TestPrisma, gameId: string, base: string, cast: Array<[{ id: string }, { id: string }]>) {
  const session = await orgaSession(prisma, gameId, base)
  await prisma.sessionParticipant.createMany({ data: cast.map(([, who]) => ({ sessionId: session.id, participantId: who.id, role: 'participant' as const })) })
  await prisma.sessionAssignment.createMany({ data: cast.map(([role, who]) => ({ gameId, sessionId: session.id, characterId: role.id, participantId: who.id })) })
  return session
}

// Assistant d'IA de test (EPIC-033) : son adresse de retour n'existe pas, `captureCallback` la capte
export const AI_REDIRECT = 'http://localhost:9999/callback'

// Demande d'autorisation d'un assistant inscrit dynamiquement : l'adresse de la page « Autoriser »
export async function authorizationRequest(page: Page, clientName: string) {
  const client = await (await page.request.post('/oauth/register', { data: { client_name: clientName, redirect_uris: [AI_REDIRECT] } })).json()
  const challenge = createHash('sha256').update('v'.repeat(50)).digest('base64url')
  const response = await page.request.get(`/oauth/authorize?${new URLSearchParams({
    response_type: 'code', client_id: client.client_id, redirect_uri: AI_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'etat-e2e'
  })}`, { maxRedirects: 0 })
  return response.headers().location!
}

// Adresse de retour de l'assistant, captée : `seen.url` la donne une fois la décision prise
export async function captureCallback(page: Page) {
  const seen = { url: '' }
  await page.route(`${AI_REDIRECT}**`, (route) => {
    seen.url = route.request().url()
    return route.fulfill({ body: 'ok' })
  })
  return seen
}

// Page Inscriptions filtrée sur le jeu du test : sans filtre, elle charge la sélection de tous les jeux des tests
// voisins, et celle du jeu attendu peut arriver après le délai d'une assertion
// Page Inscriptions d'un jeu, depuis le résumé (SPEC-020), sur l'onglet demandé
export async function openRegistrations(page: Page, gameTitle: string, tab?: 'Vivier' | 'Réglages') {
  await page.goto('/registrations')
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: gameTitle, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: gameTitle, exact: true })).toBeVisible()
  await page.waitForLoadState('networkidle')
  if (tab) await registrationTab(page, tab)
}

// Onglet de la page Inscriptions d'un jeu (SPEC-020, R4) ; « Vivier » porte le nombre de personnes
export async function registrationTab(page: Page, tab: 'Sessions' | 'Vivier' | 'Réglages') {
  await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
}

export type QuestionnaireQuestion = { id: string, label: string, type: 'text' | 'single' | 'multiple' | 'scale', required: boolean, options?: string[] }

// Questionnaire d'un jeu propre au test (US-203) : ses personnages PJ (noms dans `names`, identifiants dans `roles`), son formulaire (version 1) et son vivier
export async function questionnaireGame(prisma: TestPrisma, base: string, characters: string[], questions: QuestionnaireQuestion[]) {
  const game = await orgaGame(prisma, base)
  const roles: Record<string, string> = {}
  const names: Record<string, string> = {}
  for (const character of characters) {
    names[character] = uniqueName(character)
    roles[character] = (await prisma.character.create({ data: { name: names[character], slug: slugOf(names[character]), gameId: game.id, type: 'pj' } })).id
  }
  await prisma.registrationForm.create({ data: { gameId: game.id, versions: { create: { number: 1, definition: { ...DEFAULT_REGISTRATION_FORM_DEFINITION, questions } } } } })
  const period = await prisma.registrationPeriod.create({ data: { gameId: game.id, publicId: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, state: 'open' } })
  return { game, roles, names, period }
}

// Réponses de personnes du vivier aux questions du jeu
export async function questionnaireAnswers(prisma: TestPrisma, ctx: Awaited<ReturnType<typeof questionnaireGame>>, rows: Array<Record<string, string>>) {
  for (const [index, questionAnswers] of rows.entries()) {
    const name = uniqueName(`Personne ${index + 1}`)
    const email = `${slugOf(name)}@example.test`
    const person = await withFicheValues(prisma.participant.create({ data: { slug: slugOf(name), email, gameLinks: { create: { gameId: ctx.game.id , name: name } } } }), { name: name })
    await prisma.registration.create({ data: { gameId: ctx.game.id, periodId: ctx.period.id, participantId: person.id, status: 'received', source: 'form', email, questionAnswers } })
  }
}
