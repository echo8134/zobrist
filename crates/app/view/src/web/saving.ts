/** Stand-in until claude/web-saving is pushed. Not to be committed. */
export const newAnalysisPath = "My analyses.pgn";
export const analysisPath = ({ id, title }: { id: string; title: string }) =>
  `/${id}/${title}.pgn`;
export const analysisId = (path: string) =>
  /^\/([0-9a-f]{32})\//.exec(path)?.[1];
