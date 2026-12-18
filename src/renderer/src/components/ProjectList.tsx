import { useState } from 'react'
import type { ProjectRecord } from '@shared/types'
import { fadersText, projectWorkOf, type ProjectWork } from '@shared/balance'
import { NO_TAGS, filterProjects, openedText, tagCounts, toggleTag } from '../lib/projectTags'

const SAVED_FILTER = 'starwright.projectTags'

/** What the project's own equalizer settings are, for the badge's tooltip. */
function ownWorkTitle(work: ProjectWork): string {
  return `This project has its own equalizer settings: ${work.mode === 'auto' ? 'Auto' : fadersText(work.faders)}. Change them from the equalizer at the top while the project is open.`
}

function savedFilter(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_FILTER) ?? '[]') as unknown
    return Array.isArray(saved) ? saved.filter((t): t is string => typeof t === 'string') : []
  } catch {
    return []
  }
}

interface ProjectListProps {
  projects: ProjectRecord[]
  onOpen: (project: ProjectRecord) => void
  onRemove: (project: ProjectRecord) => void
  onTags: (project: ProjectRecord, tags: string[]) => Promise<void>
}

/** The projects, last opened first, with the user's tags to filter by and a search box. */
function ProjectList({ projects, onOpen, onRemove, onTags }: ProjectListProps) {
  const [chosen, setChosen] = useState<string[]>(savedFilter)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const tags = tagCounts(projects)
  // A tag no project has any more can't hold the list empty.
  const active = chosen.filter((t) => tags.some((c) => c.tag === t))
  const matching = filterProjects(projects, active, search)
  // The project being tagged stays in view even when its new tags take it out of the filter.
  const shown = projects.filter((p) => p.id === editing || matching.includes(p))

  const choose = (next: string[]): void => {
    setChosen(next)
    setEditing(null)
    try {
      localStorage.setItem(SAVED_FILTER, JSON.stringify(next))
    } catch {
      // Only not remembered for next time.
    }
  }

  return (
    <div className="recent-projects">
      {projects.length > 1 && (
        <input
          className="project-search"
          type="search"
          placeholder="Search projects"
          aria-label="Search projects"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setEditing(null)
          }}
        />
      )}
      {tags.length > 0 && (
        <div className="project-tag-filter" role="group" aria-label="Filter by tag">
          <button className="project-tag" aria-pressed={active.length === 0} onClick={() => choose([])}>
            All <small>{projects.length}</small>
          </button>
          {tags.map(({ tag, count }) => (
            <button key={tag} className="project-tag" aria-pressed={active.includes(tag)} onClick={() => choose(toggleTag(active, tag))}>
              {tag === NO_TAGS ? 'No tags' : tag} <small>{count}</small>
            </button>
          ))}
        </div>
      )}
      <ul>
        {shown.map((project) => (
          <li key={project.id} className="project-item">
            <div className="project-line">
              <button className={`project-row${project.missing ? ' missing' : ''}`} onClick={() => onOpen(project)}>
                <span className="project-name">
                  {project.name}
                  {project.missing && <span className="project-missing">Not on this computer</span>}
                  {projectWorkOf(project.work) && (
                    <span className="project-own-work" title={ownWorkTitle(projectWorkOf(project.work)!)}>
                      Own faders
                    </span>
                  )}
                  {project.tags?.map((t) => (
                    <span key={t} className="project-tag-label">
                      {t}
                    </span>
                  ))}
                </span>
                <span className="project-path" title={project.path}>
                  {[openedText(project.lastOpened), project.path].filter(Boolean).join(' · ')}
                </span>
              </button>
              <button
                className="project-tag-edit"
                title="Add or remove this project's tags"
                aria-label={`Tags for ${project.name}`}
                aria-expanded={editing === project.id}
                onClick={() => setEditing(editing === project.id ? null : project.id)}
              >
                Tags
              </button>
              <button
                className="project-remove"
                title="Remove from this list (your folder and files aren't touched)"
                aria-label={`Remove ${project.name} from the list`}
                onClick={() => onRemove(project)}
              >
                ✕
              </button>
            </div>
            {editing === project.id && (
              <TagEditor
                key={project.id}
                tags={project.tags ?? []}
                known={tags.map((t) => t.tag).filter((t) => t !== NO_TAGS)}
                onChange={(next) => onTags(project, next)}
                onDone={() => setEditing(null)}
              />
            )}
          </li>
        ))}
      </ul>
      {shown.length === 0 && (
        <p className="modal-muted">
          No projects match.{' '}
          <button
            className="project-tag"
            onClick={() => {
              setSearch('')
              choose([])
            }}
          >
            Show all
          </button>
        </p>
      )}
    </div>
  )
}

interface TagEditorProps {
  tags: string[]
  known: string[]
  onChange: (tags: string[]) => Promise<void>
  onDone: () => void
}

/** Under a project: every tag in use, pressed when the project has it, and a box for a new one. Saved as it's clicked. */
function TagEditor({ tags, known, onChange, onDone }: TagEditorProps) {
  // Tags seen while it's open stay on offer, so one switched off by mistake can be switched back on.
  const [offered, setOffered] = useState(known)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const all = [...new Set([...offered, ...tags])]

  const save = async (next: string[]): Promise<void> => {
    setOffered(all)
    setBusy(true)
    await onChange(next)
    setBusy(false)
  }

  return (
    <form
      className="project-tag-editor"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onDone()
      }}
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        if (!name.trim()) return onDone()
        await save([...tags, ...name.split(',')])
        setName('')
      }}
    >
      {all.map((tag) => (
        <button
          key={tag}
          type="button"
          className="project-tag"
          aria-pressed={tags.includes(tag)}
          disabled={busy}
          onClick={() => save(tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag])}
        >
          {tag}
        </button>
      ))}
      <input autoFocus value={name} maxLength={80} placeholder="New tag" aria-label="New tag" onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="project-tag">
        {name.trim() ? 'Add' : 'Done'}
      </button>
    </form>
  )
}

export default ProjectList
