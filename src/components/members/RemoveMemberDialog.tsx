import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase";
import { authOperationError } from "@/lib/auth/errorMessage";

interface Member {
  user_id: string;
  display_name: string;
}

interface RemoveMemberDialogProps {
  member: Member | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fazendaId: string;
  canRemove: boolean;
  onSuccess: () => void;
}

export const RemoveMemberDialog = ({
  member,
  open,
  onOpenChange,
  fazendaId,
  canRemove,
  onSuccess,
}: RemoveMemberDialogProps) => {
  const [isLoading, setIsLoading] = useState(false);
  const { toast } = useToast();

  const handleRemove = async () => {
    if (!member) return;
    if (!canRemove) {
      toast({
        title: "Ação indisponível",
        description: "Seu papel atual não permite revogar o acesso deste integrante.",
        variant: "destructive",
      });
      onOpenChange(false);
      return;
    }

    setIsLoading(true);
    try {
      const { error } = await supabase.rpc("admin_remove_member", {
        _fazenda_id: fazendaId,
        _target_user_id: member.user_id,
      });

      if (error) throw error;

      toast({
        title: "Acesso revogado",
        description: `${member.display_name} perdeu acesso a esta fazenda.`,
      });

      onSuccess();
      onOpenChange(false);
    } catch (error: unknown) {
      toast({
        title: "Erro ao revogar acesso",
        description: authOperationError(error, "Não foi possível revogar o acesso do membro."),
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Revogar acesso de {member?.display_name}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Encerra o acesso deste membro a fazenda atual.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isLoading}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleRemove}
            disabled={isLoading}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {isLoading ? "Revogando..." : "Confirmar revogacao"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
