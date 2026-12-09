import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { Folder } from "../api/types";
import { flattenFolders, folderTree } from "../lib/folders";

interface Props {
  /** Every folder; only the unit's own are offered. */
  folders: Folder[];
  unitId: string;
  value: string | null;
  onChange: (id: string | null) => void;
  id?: string;
  /** Folders that cannot be chosen, e.g. a folder and its subfolders when moving it. */
  exclude?: Set<string>;
  /** The label of the empty choice; "No folder" by default. */
  noneLabel?: string;
}

/** Native select of a unit's folders, nesting shown by indentation. */
export function FolderSelect({ folders, unitId, value, onChange, id, exclude, noneLabel }: Props) {
  const { t } = useTranslation();
  const options = useMemo(
    () => flattenFolders(folderTree(folders.filter((f) => f.org_unit_id === unitId))).filter((f) => !exclude?.has(f.id)),
    [folders, unitId, exclude],
  );
  return (
    <select id={id} className="select" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{noneLabel ?? t("folders.none")}</option>
      {options.map((f) => (
        <option key={f.id} value={f.id}>
          {"   ".repeat(f.depth + 1)}
          {f.name}
        </option>
      ))}
    </select>
  );
}
