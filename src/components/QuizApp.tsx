import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@chirag127/oriz-shell/ui/accordion'
import { Alert, AlertDescription, AlertTitle } from '@chirag127/oriz-shell/ui/alert'
import { Badge } from '@chirag127/oriz-shell/ui/badge'
import { Button } from '@chirag127/oriz-shell/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@chirag127/oriz-shell/ui/card'
import { Input } from '@chirag127/oriz-shell/ui/input'
import { Label } from '@chirag127/oriz-shell/ui/label'
import { NativeSelect, NativeSelectOption } from '@chirag127/oriz-shell/ui/native-select'
import { Progress } from '@chirag127/oriz-shell/ui/progress'
import { Tabs, TabsList, TabsTrigger } from '@chirag127/oriz-shell/ui/tabs'
import { cn } from '@chirag127/oriz-shell'
import { useCallback, useEffect, useRef, useState } from 'react'
import { confettiBurst } from '../lib/confetti'
import { allDecks, deleteDeck, getDeck, saveDeck } from '../lib/db'
import { deckToCsv, download, quizToJson, quizToText } from '../lib/export'
import { type FlashPair, generateCards, generateQuiz } from '../lib/generate'
import type { Card as FlashCard, Deck, Grade, Question } from '../lib/srs'
import { dueCards, newCard, schedule, scoreQuiz, shuffleQuestion } from '../lib/srs'

type Mode = 'quiz' | 'cards'
type Stage = 'setup' | 'loading' | 'quiz' | 'result' | 'review'

const uid = (): string =>
  crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`

const SAMPLE = `The water cycle moves water through evaporation, condensation, precipitation, and collection. The sun heats water in oceans and lakes, turning it into vapor (evaporation). Vapor rises, cools, and forms clouds (condensation). When clouds get heavy, water falls as rain or snow (precipitation). Water collects in rivers, lakes, and groundwater, then the cycle repeats.`

export default function QuizApp() {
  const [mode, setMode] = useState<Mode>('quiz')
  const [stage, setStage] = useState<Stage>('setup')
  const [source, setSource] = useState('')
  const [count, setCount] = useState(8)
  const [difficulty, setDifficulty] = useState('medium')
  const [model, setModel] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [error, setError] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  // quiz state
  const [questions, setQuestions] = useState<Question[]>([])
  const [qi, setQi] = useState(0)
  const [chosen, setChosen] = useState<number[]>([])
  const [locked, setLocked] = useState(false)
  const [streak, setStreak] = useState(0)

  // deck / review state
  const [decks, setDecks] = useState<Deck[]>([])
  const [deck, setDeck] = useState<Deck | null>(null)
  const [reviewQueue, setReviewQueue] = useState<FlashCard[]>([])
  const [flipped, setFlipped] = useState(false)

  useEffect(() => {
    allDecks().then(setDecks).catch(() => {})
  }, [])

  const loadModels = useCallback(async () => {
    try {
      const { listModels } = await import('@chirag127/oz-ai')
      setModels(await listModels())
    } catch {
      /* AI optional */
    }
  }, [])
  useEffect(() => {
    loadModels()
  }, [loadModels])

  const startReview = useCallback((d: Deck) => {
    const q = dueCards(d)
    setDeck(d)
    setReviewQueue(q.length ? q : d.cards.slice())
    setFlipped(false)
    setStage('review')
    setError('')
  }, [])

  const generate = useCallback(async () => {
    const text = source.trim() || SAMPLE
    setError('')
    setStage('loading')
    abortRef.current = new AbortController()
    try {
      if (mode === 'quiz') {
        const qs = await generateQuiz(text, {
          count,
          difficulty,
          model: model || undefined,
          signal: abortRef.current.signal,
        })
        setQuestions(qs.map(shuffleQuestion))
        setQi(0)
        setChosen([])
        setLocked(false)
        setStreak(0)
        setStage('quiz')
      } else {
        const pairs = await generateCards(text, {
          count,
          difficulty,
          model: model || undefined,
          signal: abortRef.current.signal,
        })
        const d: Deck = {
          id: uid(),
          title: text.slice(0, 40).replace(/\s+/g, ' ').trim() || 'Untitled deck',
          createdAt: Date.now(),
          cards: pairs.map((p: FlashPair) => newCard(uid(), p.front, p.back)),
        }
        await saveDeck(d)
        setDecks(await allDecks())
        startReview(d)
      }
    } catch (e) {
      setError(
        e instanceof Error && e.message === 'aborted'
          ? 'Cancelled.'
          : 'AI could not generate right now (all providers busy). Try again, pick another model, or use the sample.',
      )
      setStage('setup')
    }
  }, [source, mode, count, difficulty, model, startReview])

  // --- quiz flow ---
  function answer(idx: number) {
    if (locked) return
    const next = chosen.slice()
    next[qi] = idx
    setChosen(next)
    setLocked(true)
    const correct = idx === questions[qi].answer
    if (correct) {
      const s = streak + 1
      setStreak(s)
      if (s >= 3) confettiBurst()
    } else setStreak(0)
  }

  function nextQuestion() {
    if (qi + 1 >= questions.length) {
      setStage('result')
      if (scoreQuiz(questions, chosen).percent === 100) confettiBurst(200)
    } else {
      setQi(qi + 1)
      setLocked(false)
    }
  }

  // --- review flow ---
  async function gradeCard(g: Grade) {
    if (!deck || !reviewQueue.length) return
    const card = reviewQueue[0]
    const updated = schedule(card, g)
    const nextDeck: Deck = { ...deck, cards: deck.cards.map((c) => (c.id === card.id ? updated : c)) }
    await saveDeck(nextDeck)
    setDeck(nextDeck)
    setDecks(await allDecks())
    setReviewQueue(reviewQueue.slice(1))
    setFlipped(false)
  }

  async function removeDeck(id: string) {
    await deleteDeck(id)
    setDecks(await allDecks())
    if (deck?.id === id) {
      setDeck(null)
      setStage('setup')
    }
  }

  const result = stage === 'result' ? scoreQuiz(questions, chosen) : null

  return (
    <div className="w-full pb-8">
      <ModeTabs
        mode={mode}
        setMode={(m) => {
          setMode(m)
          setStage('setup')
          setError('')
        }}
        disabled={stage === 'loading'}
      />

      {stage === 'setup' && (
        <SetupPanel
          source={source}
          setSource={setSource}
          count={count}
          setCount={setCount}
          difficulty={difficulty}
          setDifficulty={setDifficulty}
          model={model}
          setModel={setModel}
          models={models}
          mode={mode}
          onGenerate={generate}
          error={error}
        />
      )}

      {stage === 'loading' && (
        <Card className="mt-4">
          <CardContent className="items-center gap-4 py-10 text-center">
            <div className="text-2xl font-semibold text-foreground animate-pulse">thinking...</div>
            <p className="text-muted-foreground">Writing your {mode === 'quiz' ? 'quiz' : 'flashcards'} with AI</p>
            <Button variant="outline" onClick={() => abortRef.current?.abort()}>
              Cancel
            </Button>
          </CardContent>
        </Card>
      )}

      {stage === 'quiz' && questions[qi] && (
        <QuizView
          question={questions[qi]}
          index={qi}
          total={questions.length}
          chosen={chosen[qi]}
          locked={locked}
          streak={streak}
          onAnswer={answer}
          onNext={nextQuestion}
        />
      )}

      {stage === 'result' && result && (
        <ResultView
          result={result}
          questions={questions}
          onRetry={() => {
            setQi(0)
            setChosen([])
            setLocked(false)
            setStreak(0)
            setStage('quiz')
          }}
          onNew={() => setStage('setup')}
        />
      )}

      {stage === 'review' && deck && (
        <ReviewView
          deck={deck}
          queue={reviewQueue}
          flipped={flipped}
          onFlip={() => setFlipped((f) => !f)}
          onGrade={gradeCard}
          onDone={() => setStage('setup')}
        />
      )}

      {stage === 'setup' && decks.length > 0 && (
        <SavedDecks
          decks={decks}
          onOpen={(d) => {
            getDeck(d.id).then((full) => full && startReview(full))
          }}
          onDelete={removeDeck}
        />
      )}
    </div>
  )
}

function ModeTabs({ mode, setMode, disabled }: { mode: Mode; setMode: (m: Mode) => void; disabled: boolean }) {
  return (
    <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)} className="mt-4">
      <TabsList aria-label="Tool mode">
        <TabsTrigger value="quiz" disabled={disabled}>
          MCQ Quiz
        </TabsTrigger>
        <TabsTrigger value="cards" disabled={disabled}>
          Flashcards
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
}

interface SetupPanelProps {
  source: string
  setSource: (s: string) => void
  count: number
  setCount: (n: number) => void
  difficulty: string
  setDifficulty: (d: string) => void
  model: string
  setModel: (m: string) => void
  models: string[]
  mode: Mode
  onGenerate: () => void
  error: string
}

function SetupPanel(p: SetupPanelProps) {
  return (
    <Card className="mt-4">
      <CardContent className="gap-4">
        <div className="grid gap-2">
          <Label htmlFor="quiz-source" className="font-semibold">
            Paste your notes or a topic
          </Label>
          <textarea
            id="quiz-source"
            className="min-h-40 w-full min-w-0 resize-y rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
            value={p.source}
            onChange={(e) => p.setSource(e.target.value)}
            placeholder="e.g. Paste a chapter, or type: 'The French Revolution causes and outcomes'"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-3 [&>div]:min-w-0">
          <div className="grid gap-1.5">
            <Label htmlFor="quiz-count" className="text-muted-foreground">
              How many
            </Label>
            <Input
              id="quiz-count"
              type="number"
              min={3}
              max={30}
              value={p.count}
              onChange={(e) => p.setCount(Math.max(3, Math.min(30, +e.target.value || 8)))}
            />
          </div>
          {p.mode === 'quiz' && (
            <div className="grid gap-1.5">
              <Label htmlFor="quiz-difficulty" className="text-muted-foreground">
                Difficulty
              </Label>
              <NativeSelect
                id="quiz-difficulty"
                className="w-full"
                value={p.difficulty}
                onChange={(e) => p.setDifficulty(e.target.value)}
              >
                <NativeSelectOption value="easy">Easy</NativeSelectOption>
                <NativeSelectOption value="medium">Medium</NativeSelectOption>
                <NativeSelectOption value="hard">Hard</NativeSelectOption>
              </NativeSelect>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="quiz-model" className="text-muted-foreground">
              AI model
            </Label>
            <NativeSelect
              id="quiz-model"
              className="w-full"
              value={p.model}
              onChange={(e) => p.setModel(e.target.value)}
            >
              <NativeSelectOption value="">Auto (failover)</NativeSelectOption>
              {p.models.map((m) => (
                <NativeSelectOption key={m} value={m}>
                  {m}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </div>
        {p.error && (
          <Alert variant="destructive">
            <AlertDescription>{p.error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" className="px-6 text-base font-semibold" onClick={p.onGenerate}>
            {p.mode === 'quiz' ? 'Make quiz' : 'Make cards'}
          </Button>
          <Button variant="link" onClick={() => p.setSource('')}>
            Clear
          </Button>
          <span className="text-xs text-muted-foreground">Empty = uses a sample topic.</span>
        </div>
      </CardContent>
    </Card>
  )
}

function QuizView(p: {
  question: Question
  index: number
  total: number
  chosen?: number
  locked: boolean
  streak: number
  onAnswer: (i: number) => void
  onNext: () => void
}) {
  const progress = Math.round(((p.index + (p.locked ? 1 : 0)) / Math.max(1, p.total)) * 100)
  return (
    <Card className="mt-4">
      <CardHeader className="gap-3">
        <div className="flex items-center justify-between gap-2">
          <Badge variant="secondary">
            Q{p.index + 1} / {p.total}
          </Badge>
          <span aria-live="polite">
            {p.streak >= 2 && (
              <Badge variant="default">
                {'*'.repeat(Math.min(p.streak, 5))} {p.streak} streak!
              </Badge>
            )}
          </span>
        </div>
        <Progress value={progress} aria-label="Quiz progress" />
        <CardTitle className="pt-1 text-xl md:text-2xl">{p.question.q}</CardTitle>
      </CardHeader>
      <CardContent className="gap-4">
        <div className="grid gap-2.5">
          {p.question.options.map((opt, i) => {
            const isChosen = p.chosen === i
            const isCorrect = i === p.question.answer
            const cls = !p.locked ? '' : isCorrect ? 'option-correct' : isChosen ? 'option-wrong' : 'opacity-60'
            return (
              <Button
                key={i}
                variant="outline"
                disabled={p.locked}
                onClick={() => p.onAnswer(i)}
                className={cn('h-auto w-full justify-start gap-3 p-3 text-left whitespace-normal', cls)}
              >
                <Badge variant="outline" className="size-7 shrink-0 rounded-full font-semibold">
                  {String.fromCharCode(65 + i)}
                </Badge>
                <span>{opt}</span>
              </Button>
            )
          })}
        </div>
        {p.locked && (
          <div className="grid gap-3">
            {p.question.explanation && (
              <Alert className="border-l-4 border-l-primary bg-muted/50">
                <AlertTitle>Why</AlertTitle>
                <AlertDescription>{p.question.explanation}</AlertDescription>
              </Alert>
            )}
            <Button className="self-start" onClick={p.onNext}>
              {p.index + 1 >= p.total ? 'See score' : 'Next'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function ResultView(p: {
  result: ReturnType<typeof scoreQuiz>
  questions: Question[]
  onRetry: () => void
  onNew: () => void
}) {
  const grade =
    p.result.percent >= 90
      ? 'Top of the class!'
      : p.result.percent >= 70
        ? 'Solid work.'
        : p.result.percent >= 50
          ? 'Keep studying.'
          : 'Back to the board.'
  return (
    <Card className="mt-4 text-center">
      <CardHeader className="items-center justify-items-center gap-2">
        <div className="text-6xl font-bold text-foreground">{p.result.percent}%</div>
        <CardDescription className="text-base text-foreground">
          {p.result.correct} / {p.result.total} correct
        </CardDescription>
        <Badge variant="secondary">{grade}</Badge>
      </CardHeader>
      <CardContent className="gap-5">
        {p.result.wrong.length > 0 && (
          <Accordion type="single" collapsible className="text-left">
            <AccordionItem value="missed" className="border-b-0">
              <AccordionTrigger className="font-semibold text-primary">
                Review {p.result.wrong.length} missed
              </AccordionTrigger>
              <AccordionContent>
                <ul className="grid gap-3">
                  {p.result.wrong.map((w) => (
                    <li key={w.index}>
                      <Card size="sm">
                        <CardContent className="gap-2">
                          <p className="font-semibold">{w.question.q}</p>
                          <Badge variant="outline" className="option-correct h-auto whitespace-normal py-1 text-left">
                            Correct: {w.question.options[w.question.answer]}
                          </Badge>
                          {w.question.explanation && (
                            <p className="text-sm text-muted-foreground">{w.question.explanation}</p>
                          )}
                        </CardContent>
                      </Card>
                    </li>
                  ))}
                </ul>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        )}
      </CardContent>
      <CardFooter className="flex-wrap justify-center gap-2.5">
        <Button onClick={p.onRetry}>Retry</Button>
        <Button variant="outline" onClick={() => download('quiz.txt', quizToText(p.questions), 'text/plain')}>
          Export TXT
        </Button>
        <Button variant="outline" onClick={() => download('quiz.json', quizToJson(p.questions), 'application/json')}>
          Export JSON
        </Button>
        <Button variant="secondary" onClick={p.onNew}>
          New
        </Button>
      </CardFooter>
    </Card>
  )
}

function ReviewView(p: {
  deck: Deck
  queue: FlashCard[]
  flipped: boolean
  onFlip: () => void
  onGrade: (g: Grade) => void
  onDone: () => void
}) {
  const card = p.queue[0]
  if (!card) {
    return (
      <Card className="mt-4 text-center">
        <CardHeader className="justify-items-center">
          <CardTitle className="text-2xl">Deck done!</CardTitle>
          <CardDescription>
            All due cards reviewed. Come back later — spaced repetition schedules the rest.
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex-wrap justify-center gap-3">
          <Button
            variant="outline"
            onClick={() => download(`${p.deck.title}.csv`, deckToCsv(p.deck), 'text/csv')}
          >
            Export CSV
          </Button>
          <Button onClick={p.onDone}>Done</Button>
        </CardFooter>
      </Card>
    )
  }
  return (
    <section className="mt-4 grid gap-4">
      <div className="flex items-center justify-between gap-2 text-sm">
        <Badge variant="secondary">{p.deck.title}</Badge>
        <Badge variant="outline">{p.queue.length} left</Badge>
      </div>
      <Button
        variant="outline"
        className={cn(
          'flip h-auto aspect-[3/2] w-full bg-card p-0 text-center text-xl whitespace-normal shadow-xs hover:bg-card',
          p.flipped && 'is-flipped',
        )}
        onClick={p.onFlip}
        aria-label="Flip card"
      >
        <div className="flip-inner h-full w-full">
          <div className="flip-face">
            <span>{card.front}</span>
          </div>
          <div className="flip-face flip-back">
            <span className="text-foreground">{card.back}</span>
          </div>
        </div>
      </Button>
      {!p.flipped ? (
        <Button size="lg" className="mx-auto px-8" onClick={p.onFlip}>
          Show answer
        </Button>
      ) : (
        <div className="grid grid-cols-4 gap-2">
          {(
            [
              ['Again', 0, 'destructive'],
              ['Hard', 3, 'outline'],
              ['Good', 4, 'secondary'],
              ['Easy', 5, 'default'],
            ] as [string, Grade, 'destructive' | 'outline' | 'secondary' | 'default'][]
          ).map(([label, g, variant]) => (
            <Button key={label} variant={variant} className="h-11 font-semibold" onClick={() => p.onGrade(g)}>
              {label}
            </Button>
          ))}
        </div>
      )}
      <Button variant="link" className="mx-auto" onClick={p.onDone}>
        Exit deck
      </Button>
    </section>
  )
}

function SavedDecks({
  decks,
  onOpen,
  onDelete,
}: {
  decks: Deck[]
  onOpen: (d: Deck) => void
  onDelete: (id: string) => void
}) {
  return (
    <section className="mt-10 grid gap-3">
      <h2 className="w-fit text-2xl font-semibold text-foreground">Saved decks</h2>
      <ul className="grid gap-2">
        {decks.map((d) => {
          const due = dueCards(d).length
          return (
            <li key={d.id}>
              <Card size="sm">
                <CardContent className="flex-row items-center justify-between gap-3">
                  <Button
                    variant="ghost"
                    className="h-auto min-w-0 flex-1 flex-wrap justify-start gap-2 px-2 py-1 text-left whitespace-normal"
                    onClick={() => onOpen(d)}
                  >
                    <span className="font-semibold">{d.title}</span>
                    <Badge variant="secondary">{d.cards.length} cards</Badge>
                    <Badge variant={due > 0 ? 'default' : 'outline'}>{due} due</Badge>
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => onDelete(d.id)}
                    aria-label={`Delete ${d.title}`}
                  >
                    Delete
                  </Button>
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
